import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { readDiagnosticSummary } from './diagnostic-collector.mjs';
import { lookupDiagnosticIssue, publishDiagnosticIssue } from './publish-diagnostic-issue.mjs';
import { triageDesktopTrace } from './triage-desktop-trace.mjs';

const root = resolve(import.meta.dirname, '..');
const fixture = join(root, 'tests/desktop-integration/mousepad-save.mjs');
const bundle = join(root, 'dist/desktop/cli.mjs');
const signature = 'desktop.sequence.acknowledged-unknown';
const day = 86400000;
const reconcileInterval = 3600000;
const exec = promisify(execFile);
const digest = async file => createHash('sha256').update(await readFile(file)).digest('hex');
async function buildIdentity() {
  const [cliSha256, testSha256] = await Promise.all([digest(bundle), digest(fixture)]);
  return { cliSha256, testSha256 };
}

async function runMousepad() {
  const dir = await mkdtemp(join(tmpdir(), 'loefo-diagnostic-check-'));
  const out = join(dir, 'run');
  try {
    // Both the bundled CLI and the model-free, offline fixture come from the maintainer checkout.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(path|systemroot|windir|comspec|home|userprofile|localappdata|appdata|temp|tmp|tmpdir|docker_.+)$/i.test(name)));
    try {
      await exec(process.execPath, [fixture, '--runs', '1', '--out', out], {
        cwd: root, env, windowsHide: true, timeout: 120000, maxBuffer: 128 * 1024,
      });
    } catch (error) {
      // The exact receipt regression exits with an assertion/tool error and a structured report.
      if (error.killed || typeof error.code !== 'number') throw Error('Fixture did not finish');
    }
    return JSON.parse(await readFile(join(out, 'results.json'), 'utf8'));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

function classify(f, build) {
  if (!f || f.cliSha256 !== build.cliSha256 || f.testSha256 !== build.testSha256 ||
      f.planned !== 1 || f.results?.length !== 1 || !Array.isArray(f.results[0]?.calls)) return {};
  const row = f.results[0];
  if (f.status === 'passed' && f.passed === 1 && f.failed === 0 && row.passed === true &&
      /^[0-9a-f]{64}$/.test(row.actualSha256) && row.actualSha256 === row.expectedSha256) return { healthy: true };
  if (f.status !== 'failed' || f.failed !== 1 || f.passed !== 0 ||
      !row.error?.startsWith('desktop_sequence ')) return {};
  const call = row.calls.at(-1);
  if (call?.name !== 'desktop_sequence' || call.error !== 'action_outcome_unknown') return {};
  let actual;
  try { actual = JSON.parse(row.error.slice('desktop_sequence '.length)); } catch { return {}; }
  if (actual.code !== call.error || actual.completedSteps !== call.completedSteps ||
      actual.postObservation !== call.postObservation || actual.uncertainStep !== call.uncertainStep) return {};
  const pair = { employee: 'fixture', job: 'reproduction', seq: 1, tool: call.name };
  const result = triageDesktopTrace([
    JSON.stringify({ ...pair, event: 'rpc-start', steps: call.requestedSteps }),
    JSON.stringify({ ...pair, event: 'rpc-end', ok: false, code: call.error,
      completedSteps: call.completedSteps, postObservation: call.postObservation, uncertainStep: call.uncertainStep }),
  ].join('\n'));
  return result.findings.some(finding => finding.signature === signature) ? { confirmed: result } : {};
}

async function deliver(db, report, publish, ready, time) {
  if (!ready) return { status: 'awaiting_credentials' };
  // Persist the claim and give the active publisher a full interval before any reconciliation.
  const claim = db.prepare(`INSERT INTO diagnostic_issue_delivery(signature,state,retry_ms) VALUES(?, 'posting', ?)
    ON CONFLICT(signature) DO UPDATE SET state='posting', retry_ms=excluded.retry_ms
    WHERE state='retry' AND retry_ms<=? RETURNING signature`).get(signature, time + reconcileInterval, time);
  if (!claim) return deliveryStatus(db);
  let outcome;
  try { outcome = await publish(report, ['--publish', '--confirmed-current-build']); }
  catch (error) {
    const safeToRetry = /^(?:Could not (?:verify the GitHub App installation identity|check existing GitHub issues)|GITHUB_TOKEN does not match LOEFO_ISSUE_BOT_LOGIN|Publishing requires |Invalid GitHub issue listing|Incomplete GitHub issue listing|Issue lookup exceeded)/.test(error?.message ?? '');
    outcome = { status: safeToRetry ? 'rejected' : 'uncertain' };
  }
  if (['created', 'already_reported'].includes(outcome?.status) && Number.isSafeInteger(outcome.number) && outcome.number > 0) {
    db.prepare("UPDATE diagnostic_issue_delivery SET state='published', issue_number=? WHERE signature=?").run(outcome.number, signature);
    return { status: 'published', number: outcome.number };
  }
  const state = outcome?.status === 'rejected' ? 'retry' : 'uncertain';
  db.prepare("UPDATE diagnostic_issue_delivery SET state=?, retry_ms=? WHERE signature=? AND state='posting'")
    .run(state, time + reconcileInterval, signature);
  return deliveryStatus(db);
}

function deliveryStatus(db) {
  const prior = db.prepare('SELECT state, issue_number FROM diagnostic_issue_delivery WHERE signature=?').get(signature);
  if (!prior) return;
  if (prior.state === 'published') return { status: 'already_reported', number: prior.issue_number };
  return { status: prior.state === 'retry' ? 'publish_retry' : 'needs_reconciliation' };
}

async function reconcile(db, lookup, ready, time) {
  if (ready) {
    const due = db.prepare(`UPDATE diagnostic_issue_delivery SET retry_ms=?
      WHERE signature=? AND state IN ('posting','uncertain') AND retry_ms<=? RETURNING signature`)
      .get(time + reconcileInterval, signature, time);
    if (due) {
      let number;
      try { number = await lookup(); } catch { /* Leave the original delivery uncertain until a verified marker is found. */ }
      if (Number.isSafeInteger(number) && number > 0) {
        db.prepare(`UPDATE diagnostic_issue_delivery SET state='published', issue_number=?
          WHERE signature=? AND state IN ('posting','uncertain')`).run(number, signature);
      }
    }
  }
  return deliveryStatus(db);
}

export async function checkDiagnosticIssues(database, {
  now = Date.now, identifyBuild = buildIdentity, reproduce = runMousepad, publish = publishDiagnosticIssue,
  lookup = lookupDiagnosticIssue,
  ready = Boolean(process.env.GITHUB_TOKEN && process.env.LOEFO_ISSUE_BOT_LOGIN),
} = {}) {
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const signals = readDiagnosticSummary(database, now());
  const db = new DatabaseSync(database);
  try {
    db.exec(`PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS diagnostic_reproductions (
        build TEXT PRIMARY KEY, checked_ms INTEGER NOT NULL, owner TEXT NOT NULL, state TEXT NOT NULL, proof TEXT
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS diagnostic_issue_delivery (
        signature TEXT PRIMARY KEY, state TEXT NOT NULL, retry_ms INTEGER NOT NULL, issue_number INTEGER
      ) WITHOUT ROWID;`);
    const prior = deliveryStatus(db);
    if (prior?.status === 'needs_reconciliation') return await reconcile(db, lookup, ready, now());
    if (prior && prior.status !== 'publish_retry') return prior;
    if (!signals.some(s => s.component === 'desktop' && s.rule === signature && s.version === version)) return { status: 'idle' };
    const build = await identifyBuild(), key = version + ':' + build.cliSha256 + ':' + build.testSha256;
    const time = now();
    const previous = db.prepare('SELECT * FROM diagnostic_reproductions WHERE build=?').get(key);
    if (previous && previous.checked_ms > time - day) {
      if (previous.state === 'confirmed') return await deliver(db, JSON.parse(previous.proof), publish, ready, time);
      return { status: 'cooldown' };
    }
    if (previous?.state === 'healthy') {
      const newer = db.prepare(`SELECT 1 FROM diagnostic_batches WHERE component='desktop'
        AND version=? AND rule=? AND received_ms>? LIMIT 1`).get(version, signature, previous.checked_ms);
      if (!newer) return { status: 'idle' };
    }
    const owner = randomUUID();
    const claim = db.prepare(`INSERT INTO diagnostic_reproductions VALUES(?,?,?,'running',NULL)
      ON CONFLICT(build) DO UPDATE SET checked_ms=excluded.checked_ms, owner=excluded.owner, state='running', proof=NULL
      WHERE checked_ms<=? RETURNING owner`).get(key, time, owner, time - day);
    if (!claim) return { status: 'cooldown' };
    let result = {};
    try {
      result = classify(await reproduce(build), build);
      const current = await identifyBuild();
      if (build.cliSha256 !== current.cliSha256 || build.testSha256 !== current.testSha256) result = {};
    } catch { /* Missing Docker, an incomplete result or a failed fixture is not evidence. */ }
    const state = result.healthy ? 'healthy' : result.confirmed ? 'confirmed' : 'fixture_failed';
    const updated = db.prepare('UPDATE diagnostic_reproductions SET state=?,proof=? WHERE build=? AND owner=?')
      .run(state, result.confirmed ? JSON.stringify(result.confirmed) : null, key, owner);
    if (!updated.changes) return { status: 'cooldown' };
    if (result.confirmed) return await deliver(db, result.confirmed, publish, ready, now());
    return { status: state };
  } finally { db.close(); }
}

async function main(args) {
  if (!args.length || args.length > 2 || (args.length === 2 && args[1] !== '--once')) throw Error('usage');
  const once = args[1] === '--once';
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop.abort());
  do {
    let outcome;
    try { outcome = await checkDiagnosticIssues(args[0]); }
    catch { outcome = { status: 'unavailable' }; }
    if (once) {
      console.log(JSON.stringify(outcome));
      if (['fixture_failed', 'unavailable', 'needs_reconciliation', 'awaiting_credentials', 'publish_retry'].includes(outcome.status)) process.exitCode = 1;
      return;
    }
    await sleep(60000, undefined, { signal: stop.signal }).catch(() => {});
  } while (!stop.signal.aborted);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Usage: node scripts/diagnostic-issue-worker.mjs DATABASE [--once]');
    process.exitCode = 1;
  });
}
