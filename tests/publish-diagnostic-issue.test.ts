import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
// @ts-expect-error The maintainer CLI is plain JavaScript with no declaration file.
import { lookupDiagnosticIssue, publishDiagnosticIssue } from '../scripts/publish-diagnostic-issue.mjs';

const publish = ['--publish', '--confirmed-current-build'];
const bot = { type: 'Bot', login: 'test-reporter[bot]' };
const env = { GITHUB_TOKEN: 'offline-fixture', LOEFO_ISSUE_BOT_LOGIN: bot.login };
const issue = {
  signature: 'desktop.sequence.acknowledged-unknown', classification: 'confirmed_error',
  title: 'Desktop sequence returned an unknown outcome after acknowledging every step',
  occurrences: 2, affectedJobs: 1,
};
const candidate = {
  signature: 'desktop.observe.after-input', classification: 'optimization_candidate',
  title: 'Review unfiltered observations immediately after acknowledged desktop input',
  occurrences: 3, affectedJobs: 1,
};
const report = { schemaVersion: 1, scope: 'all_recorded_runs_including_replays', runsAnalyzed: 2,
  completeCalls: 9, findings: [issue, candidate] };
const noSideEffects = { get env(): never { throw Error('Read token'); }, fetch() { throw Error('Made a request'); } };
const entrypoint = 'scripts/publish-diagnostic-issue.mjs';

test('default CLI prints a local fixed-field preview and does not issue requests or access a token', async () => {
  const preview = await publishDiagnosticIssue(report, [], noSideEffects);
  assert.equal(preview.status, 'dry_run');
  assert.equal(preview.issue.title, issue.title);
  assert.ok(preview.issue.body.includes('Occurrences in the submitted report: 2'));
  assert.ok(!JSON.stringify(preview).includes(candidate.title));
  const cli = spawnSync(process.execPath, [entrypoint], { input: JSON.stringify(report), encoding: 'utf8', env: {} });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), preview);
  const malformed = spawnSync(process.execPath, [entrypoint], { input: 'PRIVATE-BROWSER-TITLE', encoding: 'utf8', env: {} });
  assert.notEqual(malformed.status, 0);
  assert.ok(!malformed.stderr.includes('PRIVATE-BROWSER-TITLE'));
});

test('requires a current reproduction, administrative publish action and exact known report schema', async () => {
  for (const flags of [['--publish'], ['--confirmed-current-build'], ['--repo=elsewhere'], [...publish, '--publish']]) {
    await assert.rejects(publishDiagnosticIssue(report, flags, noSideEffects), /requires both|Unknown or repeated/);
  }
  await assert.rejects(publishDiagnosticIssue(report, publish, { env: {} }), /GITHUB_TOKEN/);
  await assert.rejects(publishDiagnosticIssue(report, publish, { env: { GITHUB_TOKEN: 'fixture' } }), /LOEFO_ISSUE_BOT_LOGIN/);
  for (const invalid of [
    { ...report, unknown: 'PRIVATE' }, { ...report, runsAnalyzed: -1 }, { ...report, completeCalls: 1 },
    { ...report, findings: [issue, issue] }, { ...report, findings: [{ ...issue, title: 'PRIVATE' }] },
    { ...report, findings: [{ ...issue, occurrences: 0 }] }, { ...report, findings: [{ ...issue, affectedJobs: 3 }] },
    { ...report, findings: [{ ...issue, sample: 'PRIVATE' }] },
    { ...report, findings: [{ ...candidate, classification: 'confirmed_error' }] },
  ]) await assert.rejects(publishDiagnosticIssue(invalid, publish, noSideEffects), /Invalid v1 desktop triage report/);
  assert.equal((await publishDiagnosticIssue({ ...report, findings: [candidate] }, publish, noSideEffects)).status, 'no_confirmed_finding');
});

function list(data: unknown, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), { status: 200, headers });
}

function authenticated(issues: (url: string, init: RequestInit) => Promise<Response>, login = bot.login) {
  return async (url: string, init: RequestInit) => {
    if (url !== 'https://api.github.com/graphql') return issues(url, init);
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(String(init.body)), { query: 'query { viewer { login } }' });
    return list({ data: { viewer: { login } } });
  };
}

test('a mismatched installation token cannot publish or scan issues', async () => {
  const fetch = authenticated(async () => { throw Error('Unexpected REST call'); }, 'other-app[bot]');
  await assert.rejects(publishDiagnosticIssue(report, publish, { env, fetch }), /does not match/);
});

test('historical acceptance and production adopt only their own issues', async () => {
  const production=(await publishDiagnosticIssue(report)).issue;
  const historical=(await publishDiagnosticIssue(report,[],{historicalAcceptance:true})).issue;
  assert.match(historical.title,/Acceptance test.*0\.6\.7/);
  const fetch=authenticated(async (_url,init)=>{
    assert.equal(init.method ?? 'GET','GET');
    return list([{...historical,user:bot,number:4},{...production,user:bot,number:5}]);
  });
  assert.equal(await lookupDiagnosticIssue({env,fetch}),5);
  assert.equal(await lookupDiagnosticIssue({env,fetch,historicalAcceptance:true}),4);
});

test('read-only reconciliation checks bot identity and the issue marker and never creates an issue', async () => {
  const { issue: draft } = await publishDiagnosticIssue(report, [], noSideEffects);
  const entry = { ...draft, number: 31, state: 'closed' };
  for (const [user, expected] of [[bot, 31], [{ login: 'other[bot]', type: 'Bot' }, null]] as const) {
    let reads = 0;
    const fetch = authenticated(async (_url, init) => {
      assert.equal(init.method ?? 'GET', 'GET');
      reads++;
      return list([{ ...entry, user }]);
    });
    assert.equal(await lookupDiagnosticIssue({ env, fetch }), expected);
    assert.equal(reads, 1);
  }
});

test('a renamed closed issue on the next page suppresses creation, a matching PR does not', async () => {
  const draft = (await publishDiagnosticIssue(report, [], noSideEffects)).issue;
  const urls: URL[] = [];
  const fetch = async (target: string, init: RequestInit) => {
    const url = new URL(target);
    urls.push(url);
    assert.equal(url.origin + url.pathname, 'https://api.github.com/repos/halatao/loefo/issues');
    assert.equal(url.searchParams.get('state'), 'all');
    assert.equal(url.searchParams.has('creator'), false);
    assert.equal(init.method ?? 'GET', 'GET');
    assert.equal(init.redirect, 'error');
    return urls.length === 1 ?
      list([{ number: 7, title: draft.title, body: draft.body, user: bot, pull_request: {} }], { link: '<https://unrelated.invalid/>; rel="next"' }) :
      list([{ number: 11, title: 'Renamed by maintainer', body: draft.body, user: bot, state: 'closed' }]);
  };
  assert.deepEqual(await publishDiagnosticIssue(report, publish, { env, fetch: authenticated(fetch) }), { status: 'already_reported', number: 11 });
  assert.deepEqual(urls.map(url => url.searchParams.get('page')), ['1', '2']);
});

test('a copied marker from an outsider, a different bot or a non-bot cannot suppress publication', async () => {
  const draft = (await publishDiagnosticIssue(report, [], noSideEffects)).issue;
  let requests = 0;
  const fetch = async (url: string, init: RequestInit) => {
    requests++;
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer offline-fixture');
    if (requests === 1) return list([
      { number: 7, ...draft, user: { login: 'outsider', type: 'User' } },
      { number: 8, ...draft, user: { login: 'different-app[bot]', type: 'Bot' } },
      { number: 9, ...draft, user: { login: bot.login, type: 'User' } },
    ]);
    assert.equal(url, 'https://api.github.com/repos/halatao/loefo/issues');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(String(init.body)), draft);
    return Response.json({ number: 15, user: bot }, { status: 201 });
  };
  assert.deepEqual(await publishDiagnosticIssue(report, publish, { env, fetch: authenticated(fetch) }), { status: 'created', number: 15 });
  assert.equal(requests, 2);
});

test('recorded numbers read the specific issue and recheck its marker, bot and type', async () => {
  const draft=(await publishDiagnosticIssue(report,[],{historicalAcceptance:true})).issue;
  const expected={...draft,number:5,user:bot};
  for(const [entry,number] of [
    [expected,5],[{...expected,number:6},null],[{...expected,user:{type:'User',login:bot.login}},null],
    [{...expected,pull_request:{}},null],[{...expected,body:'different marker'},null],
  ] as const) {
    const fetch=authenticated(async(url,init)=>{
      assert.equal(url,'https://api.github.com/repos/halatao/loefo/issues/5');
      assert.equal(init.method ?? 'GET','GET');
      return Response.json(entry);
    });
    assert.equal(await lookupDiagnosticIssue({env,fetch,historicalAcceptance:true,number:5}),number);
  }
});

test('incomplete or rate-limited listings never reach the create endpoint', async () => {
  for (const response of [() => list([{ number: 1 }]), () => new Response(null, { status: 403 }),
    () => list([], { link: '<next>; rel="next"' })]) {
    let calls = 0;
    await assert.rejects(publishDiagnosticIssue(report, publish, { env, fetch: authenticated(async (_url:string, init: RequestInit) => {
      assert.equal(init.method ?? 'GET', 'GET');
      calls++;
      return response();
    }) }), /issue listing|check existing GitHub issues|page limit/);
    assert.ok(calls > 0 && calls <= 20);
  }
});

test('a lost create acknowledgement cannot cause a second create in the same invocation', async () => {
  for (const response of [() => { throw Error('network'); }, () => new Response(null, { status: 502 }),
    () => Response.json({}, { status: 201 }), () => Response.json({number: 7, user: {type: 'User', login: 'different'}}, {status: 201})]) {
    let posts = 0;
    await assert.rejects(publishDiagnosticIssue(report, publish, { env, fetch: authenticated(async (_url:string, init: RequestInit) => {
      if (init.method !== 'POST') return list([]);
      posts++;
      return response();
    }) }), /Unknown GitHub create outcome/);
    assert.equal(posts, 1);
  }
});
