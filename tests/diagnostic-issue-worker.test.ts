import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
// @ts-expect-error The standalone Node collector is plain JavaScript.
import { createDiagnosticCollector } from '../scripts/diagnostic-collector.mjs';
// @ts-expect-error The standalone maintenance worker is plain JavaScript.
import { checkDiagnosticIssues } from '../scripts/diagnostic-issue-worker.mjs';

const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const signature = 'desktop.sequence.acknowledged-unknown';
const build = { cliSha256: 'a'.repeat(64), testSha256: 'b'.repeat(64) };
const base = { identifyBuild: async () => build, ready: true };

async function setup(t: TestContext, entries = [{ rule: signature, version }]) {
  const dir = await mkdtemp(join(tmpdir(), 'loefo-issue-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'signals.sqlite');
  const { server, close } = createDiagnosticCollector({ database: file });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    for (const entry of entries) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/v1/diagnostics', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schemaVersion: 1, batchId: randomUUID(), component: 'desktop', count: 999, ...entry }),
      });
      assert.equal(response.status, 204);
    }
  } finally { await close(); }
  return file;
}

function failure(extra: Record<string, unknown> = {}) {
  const receipt = { code: 'action_outcome_unknown', completedSteps: 5, postObservation: 'unavailable', ...extra };
  return {
    ...build, planned: 1, passed: 0, failed: 1, status: 'failed',
    results: [{ error: 'desktop_sequence ' + JSON.stringify(receipt),
      calls: [{ name: 'desktop_sequence', requestedSteps: 5, error: receipt.code, ...receipt }] }],
  };
}
const healthy = { ...build, planned: 1, passed: 1, failed: 0, status: 'passed',
  results: [{ calls: [], expectedSha256: 'd'.repeat(64), actualSha256: 'd'.repeat(64), passed: true }] };

test('irrelevant releases and optimization candidates trigger neither a fixture nor publishing', async t => {
  const file = await setup(t, [{ version: '0.0.0', rule: signature }, { version, rule: 'desktop.observe.after-input' }]);
  const outcome = await checkDiagnosticIssues(file, {
    identifyBuild: () => assert.fail('Unexpected bundle access'), reproduce: () => assert.fail('Unexpected fixture'),
    publish: () => assert.fail('Unexpected GitHub request'),
  });
  assert.equal(outcome.status, 'idle');
});

test('healthy and unrelated failures never publish, and a process restart keeps the build cooldown', async t => {
  for (const [result, status] of [
    [healthy, 'healthy'], [failure({ uncertainStep: 5 }), 'fixture_failed'],
    [failure({ completedSteps: 3 }), 'fixture_failed'], [{ ...failure(), cliSha256: 'c'.repeat(64) }, 'fixture_failed'],
    [{ ...failure(), testSha256: 'c'.repeat(64) }, 'fixture_failed'],
  ] as const) {
    const file = await setup(t);
    const options = { ...base, reproduce: async () => result, publish: () => assert.fail('No reproduced regression') };
    assert.equal((await checkDiagnosticIssues(file, options)).status, status);
    assert.equal((await checkDiagnosticIssues(file, options)).status, 'cooldown');
  }
});

test('a concurrent trigger checks once and publishes only the current fixture evidence, once', async t => {
  const file = await setup(t);
  let release!: () => void, entered!: () => void, checks = 0, posts = 0;
  const started = new Promise<void>(r => { entered = r; });
  const finish = new Promise<void>(r => { release = r; });
  const options = { ...base, reproduce: async () => { checks++; entered(); await finish; return failure(); },
    publish: async (proof: { findings: { occurrences: number; signature: string }[] }, flags: string[]) => {
      assert.deepEqual(flags, ['--publish', '--confirmed-current-build']);
      assert.deepEqual(proof.findings.map(f => [f.signature, f.occurrences]), [[signature, 1]]);
      posts++;
      return { status: 'created', number: 42 };
    } };
  const first = checkDiagnosticIssues(file, options);
  await started;
  try { assert.equal((await checkDiagnosticIssues(file, options)).status, 'cooldown'); }
  finally { release(); }
  assert.deepEqual(await first, { status: 'published', number: 42 });
  assert.deepEqual(await checkDiagnosticIssues(file, options), { status: 'already_reported', number: 42 });
  assert.equal(checks, 1); assert.equal(posts, 1);
});

test('one healthy check does not repeat the next day on the same retained report', async t => {
  const file = await setup(t);
  let time = Date.now(), checks = 0;
  const options = { ...base, now: () => time, reproduce: async () => { checks++; return healthy; } };
  assert.equal((await checkDiagnosticIssues(file, options)).status, 'healthy');
  time += 86400001;
  assert.equal((await checkDiagnosticIssues(file, options)).status, 'idle');
  assert.equal(checks, 1);
});

test('a confirmed local result waits for credentials; an ambiguous write is never repeated', async t => {
  const file = await setup(t);
  const options = { ...base, ready: false, reproduce: async () => failure(), publish: () => assert.fail('No credentials') };
  assert.equal((await checkDiagnosticIssues(file, options)).status, 'awaiting_credentials');
  let posts = 0, persistedState;
  const withCredentials = { ...options, ready: true, reproduce: () => assert.fail('Already verified'), publish: () => {
    const observer = new DatabaseSync(file, { readOnly: true });
    try { persistedState = observer.prepare('SELECT state FROM diagnostic_issue_delivery').get()?.state; }
    finally { observer.close(); }
    posts++; throw Error('Lost acknowledgment');
  } };
  assert.equal((await checkDiagnosticIssues(file, withCredentials)).status, 'needs_reconciliation');
  assert.equal((await checkDiagnosticIssues(file, withCredentials)).status, 'needs_reconciliation');
  assert.equal(posts, 1);
  assert.equal(persistedState, 'posting');
});

test('lost acknowledgment is reconciled by one delayed lookup after restart, even after the consumer signal expires', async t => {
  const file = await setup(t);
  let time = Date.now(), posts = 0, lookups = 0;
  const options = { ...base, now: () => time, reproduce: async () => failure(),
    publish: async () => { posts++; throw Error('Lost acknowledgement'); },
    lookup: async () => { lookups++; return 41; },
  };
  assert.equal((await checkDiagnosticIssues(file, options)).status, 'needs_reconciliation');
  assert.equal((await checkDiagnosticIssues(file, options)).status, 'needs_reconciliation');
  assert.equal(lookups, 0);
  time += 31 * 86400000;
  const reads = await Promise.all([checkDiagnosticIssues(file, options), checkDiagnosticIssues(file, options)]);
  assert.ok(reads.some((result: { number?: number }) => result.number === 41));
  assert.deepEqual(await checkDiagnosticIssues(file, options), { status: 'already_reported', number: 41 });
  assert.equal(lookups, 1); assert.equal(posts, 1);
});

test('active publication and unavailable or absent markers never cause a duplicate submission', async t => {
  const file = await setup(t);
  let time = Date.now(), posts = 0, lookups = 0, release!: () => void, entered!: () => void;
  const start = new Promise<void>(r => { entered = r; }), finish = new Promise<void>(r => { release = r; });
  const options = { ...base, now: () => time, reproduce: async () => failure(),
    publish: async () => { posts++; entered(); await finish; throw Error('Lost acknowledgement'); },
    lookup: async () => { lookups++; if (lookups === 1) throw Error('Offline'); return null; },
  };
  const publishing = checkDiagnosticIssues(file, options);
  await start;
  try { assert.equal((await checkDiagnosticIssues(file, options)).status, 'needs_reconciliation'); }
  finally { release(); }
  assert.equal(lookups, 0);
  assert.equal((await publishing).status, 'needs_reconciliation');
  for (const expected of [1, 2]) {
    time += 3600001;
    assert.equal((await checkDiagnosticIssues(file, options)).status, 'needs_reconciliation');
    assert.equal((await checkDiagnosticIssues(file, options)).status, 'needs_reconciliation');
    assert.equal(lookups, expected);
  }
  assert.equal(posts, 1);
});
