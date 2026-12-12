import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
// @ts-expect-error The standalone Node collector is plain JavaScript.
import { createDiagnosticCollector, readDiagnosticSummary } from '../scripts/diagnostic-collector.mjs';

async function database(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'loefo-collector-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'reports.sqlite');
}

async function serve(file: string, run: (url: string) => Promise<void>, options = {}) {
  const { server, close } = createDiagnosticCollector({ database: file, ...options });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await run('http://127.0.0.1:' + server.address().port + '/v1/diagnostics');
  } finally { await close(); }
}

const report = () => ({
  schemaVersion: 1, batchId: randomUUID(), component: 'desktop',
  version: '0.6.7', rule: 'desktop.sequence.acknowledged-unknown', count: 7,
});
const post = (url: string, data: unknown) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

test('a concurrent repeat or retry after restart counts one batch; changed UUID contents conflict', async t => {
  const file = await database(t), data = report();
  await serve(file, async url => {
    const responses = await Promise.all([post(url, data), post(url, data), post(url, data)]);
    assert.deepEqual(responses.map(r => r.status), [204, 204, 204]);
    assert.equal((await post(url, { ...data, count: 6 })).status, 409);
  });
  await serve(file, async url => {
    assert.equal((await post(url, data)).status, 204);
    assert.equal((await post(url, { ...data, batchId: randomUUID(), count: 2 })).status, 204);
  });
  assert.deepEqual(JSON.parse(JSON.stringify(readDiagnosticSummary(file))), [
    { component: 'desktop', version: '0.6.7', rule: data.rule, batches: 2, occurrences: 9 },
  ]);
});

test('only the POST endpoint accepts bounded, exact-schema JSON and never echoes private fields', async t => {
  const file = await database(t), data = report();
  await serve(file, async url => {
    for (const body of [null, [], { ...data, url: 'https://private.example' }, { ...data, count: 0 },
      { ...data, count: 1001 }, { ...data, batchId: 'private' }, { ...data, rule: 'private' },
      { ...data, component: 'browser' }, { ...data, version: '0.6.7-private' }]) {
      const response = await post(url, body);
      assert.equal(response.status, 400);
      assert.equal(await response.text(), '');
    }
    assert.equal((await fetch(url)).status, 405);
    assert.equal((await fetch(url + '/summary')).status, 404);
    assert.equal((await fetch(url, { method: 'POST', body: JSON.stringify(data) })).status, 415);
    assert.equal((await post(url, 'x'.repeat(1600))).status, 413);
    const status = await new Promise(resolve => {
      const req = request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.write('x'.repeat(600)); req.end('x'.repeat(600));
    });
    assert.equal(status, 413);
  });
  assert.deepEqual(readDiagnosticSummary(file), []);
});

test('request and storage limits admit retries and expire batches after the retention window', async t => {
  const file = await database(t), data = report();
  let time = Date.now();
  await serve(file, async url => {
    assert.equal((await post(url, data)).status, 204);
    assert.equal((await post(url, { ...data, batchId: randomUUID() })).status, 503);
    assert.equal((await post(url, data)).status, 204);
    assert.equal((await post(url, data)).status, 429);
    time += 30 * 24 * 60 * 60000;
    assert.deepEqual(readDiagnosticSummary(file, time), []);
    assert.equal((await post(url, { ...data, count: 4 })).status, 204);
    assert.equal(readDiagnosticSummary(file, time)[0].occurrences, 4);
  }, { now: () => time, maxBatches: 1, maxRequestsPerMinute: 3 });
});

test('a locked database produces a retryable failure and no successful acknowledgement', async t => {
  const file = await database(t), data = report();
  await serve(file, async url => {
    const other = new DatabaseSync(file);
    try {
      other.exec('BEGIN IMMEDIATE');
      assert.equal((await post(url, data)).status, 503);
      assert.deepEqual(readDiagnosticSummary(file), []);
    } finally { other.close(); }
    assert.equal((await post(url, data)).status, 204);
    assert.equal(readDiagnosticSummary(file)[0].batches, 1);
  });
});
