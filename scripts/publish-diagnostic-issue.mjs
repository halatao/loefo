import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findingDefinitions } from './triage-desktop-trace.mjs';

const confirmedSignature = 'desktop.sequence.acknowledged-unknown';
const marker = '<!-- loefo-diagnostic:v1:' + confirmedSignature + ' -->';
const acceptanceMarker = '<!-- loefo-diagnostic:acceptance:desktop-0.6.7-save-as -->';
const endpoint = 'https://api.github.com/repos/halatao/loefo/issues';
const maxPages = 20;

const help = `Read a v1 triage-desktop-trace JSON report from stdin.
  node scripts/publish-diagnostic-issue.mjs
  node scripts/publish-diagnostic-issue.mjs --publish --confirmed-current-build

The default prints a local preview. Only use --confirmed-current-build after
reproducing the regression on the build being maintained. Publishing creates
a PUBLIC issue in halatao/loefo using a server-side GITHUB_TOKEN (Issues write).
Set LOEFO_ISSUE_BOT_LOGIN to the installation's bot login, e.g. github-actions[bot].
Serialize publishers for this repository. GitHub does not atomically deduplicate
concurrent creates. Previously filed issues with the marker from this verified
bot are adopted when open, closed or renamed. Keep the bot identity stable.
An uncertain POST must be reconciled in GitHub before another run.`;

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function issueDraft(report, acceptance) {
  const invalid = () => { throw Error('Invalid v1 desktop triage report'); };
  if (!exactKeys(report, ['schemaVersion', 'scope', 'runsAnalyzed', 'completeCalls', 'findings']) ||
      report.schemaVersion !== 1 || report.scope !== 'all_recorded_runs_including_replays' ||
      !count(report.runsAnalyzed) || !count(report.completeCalls) ||
      !Array.isArray(report.findings) || report.findings.length > findingDefinitions.length) invalid();

  const seen = new Set();
  let issue = null;
  for (const finding of report.findings) {
    if (!exactKeys(finding, ['signature', 'classification', 'title', 'occurrences', 'affectedJobs'])) invalid();
    const definition = findingDefinitions.find(rule => rule.signature === finding.signature);
    if (!definition || seen.has(definition.signature) || finding.title !== definition.title ||
        finding.classification !== definition.classification ||
        !count(finding.occurrences) || finding.occurrences < 1 || finding.occurrences > report.completeCalls ||
        !count(finding.affectedJobs) || finding.affectedJobs < 1 || finding.affectedJobs > report.runsAnalyzed ||
        finding.affectedJobs > finding.occurrences) invalid();
    seen.add(definition.signature);
    if (definition.signature === confirmedSignature) {
      issue = {
        title: acceptance ? '[Acceptance test] Reproduced the Loefo Desktop 0.6.7 Save As receipt error' : definition.title,
        body: [
          acceptance ? acceptanceMarker : marker, '',
          ...(acceptance ? [
            'This issue records the live diagnostics acceptance test using the signed [Desktop 0.6.7 release](https://github.com/halatao/loefo/releases/tag/preview-v0.6.7).',
            'Mousepad opened its Save As dialog after both requested keystrokes. The historical MCP tool acknowledged 2 of 2 and returned action_outcome_unknown.',
            'A second isolated X11 session reproduced the same error after the HTTPS collector accepted the report.',
            '',
          ] : []),
          'A desktop sequence reported an unknown outcome after its receipt acknowledged all requested steps.',
          'The caller needs the dispatch receipt and the status of the subsequent observation to continue safely.',
          '', 'Occurrences in the submitted report: ' + finding.occurrences,
          'Affected jobs in the submitted report: ' + finding.affectedJobs,
          'The report includes recorded replays.',
        ].join('\n'),
      };
    }
  }
  return issue;
}

function fromBot(issue, login) {
  return issue?.user?.type === 'Bot' && issue.user.login?.toLowerCase() === login;
}

function matchesIssue(entry, login, expectedMarker) {
  return !entry?.pull_request && fromBot(entry,login) && typeof entry.body==='string' &&
    entry.body.split(/\r?\n/).includes(expectedMarker);
}

async function verifyBot(request, login) {
  let identity;
  try {
    const response = await request('https://api.github.com/graphql', {
      method: 'POST', body: JSON.stringify({query: 'query { viewer { login } }'}),
    });
    if (response.status !== 200) throw Error();
    identity = await response.json();
  } catch { throw Error('Could not verify the GitHub App installation identity'); }
  if (identity?.errors || identity?.data?.viewer?.login?.toLowerCase() !== login) {
    throw Error('GITHUB_TOKEN does not match LOEFO_ISSUE_BOT_LOGIN');
  }
}

async function findExisting(request, login, expectedMarker) {
  for (let page = 1; page <= maxPages; page++) {
    let response, entries;
    try { response = await request(endpoint + '?state=all&sort=created&direction=desc&per_page=100&page=' + page); }
    catch { throw Error('Could not check existing GitHub issues'); }
    if (response.status !== 200) throw Error('Could not check existing GitHub issues (HTTP ' + response.status + ')');
    try { entries = await response.json(); } catch { throw Error('Invalid GitHub issue listing'); }
    if (!Array.isArray(entries) || entries.length > 100) throw Error('Invalid GitHub issue listing');
    for (const entry of entries) {
      if (!entry || !Number.isSafeInteger(entry.number) || entry.number < 1 ||
          typeof entry.title !== 'string' || (entry.body !== null && typeof entry.body !== 'string')) {
        throw Error('Incomplete GitHub issue listing');
      }
      if (matchesIssue(entry, login, expectedMarker)) {
        return entry.number;
      }
    }
    const next = /rel="next"/.test(response.headers.get('link') ?? '');
    if (!next && entries.length < 100) return null;
  }
  throw Error('Issue lookup exceeded its page limit. Check the repository before publishing.');
}

async function verifiedInstallation(options) {
  const {GITHUB_TOKEN: token, LOEFO_ISSUE_BOT_LOGIN: bot} = options.env ?? process.env;
  if (!token?.trim()) throw Error('Publishing requires GITHUB_TOKEN with Issues write access');
  if (typeof bot !== 'string' || !/^[a-z0-9][a-z0-9-]{0,99}\[bot\]$/i.test(bot)) {
    throw Error('Publishing requires LOEFO_ISSUE_BOT_LOGIN for the issuing GitHub App');
  }
  const login = bot.toLowerCase();
  const fetcher = options.fetch ?? globalThis.fetch;
  const request = (url, init = {}) => fetcher(url, {
    ...init, redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token,
      'User-Agent': 'loefo-diagnostic-publisher', 'Content-Type': 'application/json' },
  });
  await verifyBot(request, login);
  return { request, login };
}

export async function lookupDiagnosticIssue(options = {}) {
  const { request, login } = await verifiedInstallation(options);
  const expectedMarker=options.historicalAcceptance === true ? acceptanceMarker : marker;
  if(options.number === undefined) return findExisting(request,login,expectedMarker);
  if(!Number.isSafeInteger(options.number) || options.number<1) throw Error('Invalid diagnostic issue number');
  const response=await request(endpoint+'/'+options.number);
  if(response.status===404) return null;
  if(response.status!==200) throw Error('Could not read the recorded issue (HTTP '+response.status+')');
  const entry=await response.json();
  return entry.number===options.number && matchesIssue(entry,login,expectedMarker) ? entry.number : null;
}

// Only the internal maintainer or CI entry point calls this publisher.
export async function publishDiagnosticIssue(report, args = [], options = {}) {
  if (new Set(args).size !== args.length || args.some(arg => !['--publish', '--confirmed-current-build'].includes(arg))) {
    throw Error('Unknown or repeated option. Use --help.');
  }
  const publish = args.includes('--publish');
  if (publish !== args.includes('--confirmed-current-build')) {
    throw Error('Publishing requires both --publish and --confirmed-current-build');
  }
  const acceptance = options.historicalAcceptance === true;
  const issue = issueDraft(report, acceptance);
  if (!issue) return { status: 'no_confirmed_finding' };
  if (!publish) return { status: 'dry_run', issue };
  const { request, login } = await verifiedInstallation(options);
  const previous = await findExisting(request, login, acceptance ? acceptanceMarker : marker);
  if (previous !== null) return { status: 'already_reported', number: previous };
  let created;
  try {
    const response = await request(endpoint, { method: 'POST', body: JSON.stringify(issue) });
    if (response.status >= 400 && response.status < 500) {
      return { status: 'rejected', httpStatus: response.status };
    }
    if (response.status !== 201) throw Error();
    const result = await response.json();
    created = result.number;
    if (!Number.isSafeInteger(created) || created < 1 || !fromBot(result, login)) throw Error();
  } catch {
    throw Error('Unknown GitHub create outcome. Check for the issue in halatao/loefo before retrying.');
  }
  return { status: 'created', number: created };
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') { console.log(help); return; }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 32768) throw Error('Desktop triage report exceeds 32 KiB');
    chunks.push(chunk);
  }
  let report;
  try { report = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Error('Expected a desktop triage JSON report on stdin'); }
  const result = await publishDiagnosticIssue(report, args);
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'rejected') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : 'Diagnostic publication failed');
    process.exitCode = 1;
  });
}
