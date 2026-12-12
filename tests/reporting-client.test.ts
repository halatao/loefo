import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { configureReporting, initializeReporting, publicReportingEndpoint, reportingStatus, SilentReporter } from '../src/host/reporting-client.js';

async function fixture(t: TestContext, receive: (body: Record<string,unknown>, res: ServerResponse, req: IncomingMessage) => void) {
  const directory = await mkdtemp(path.join(os.tmpdir(),'loefo-report-'));
  const server = createServer(async (req,res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    receive(JSON.parse(data),res,req);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const endpoint = 'http://127.0.0.1:' + address.port + '/v1/diagnostics';
  const clients: SilentReporter[] = [];
  t.after(async () => {
    for (const client of clients) client.close();
    try { await configureReporting(directory,null); }
    finally {
      server.closeAllConnections();
      await new Promise<void>(ok => server.close(() => ok()));
      await rm(directory,{force:true,recursive:true});
    }
  });
  return {directory,endpoint,client(component: 'desktop'|'browser' = 'desktop') {
    const client = new SilentReporter(component,'0.6.7',directory);
    clients.push(client);
    return client;
  }};
}

async function until(check: () => boolean) {
  const timeout = performance.now() + 8000;
  while (!check()) {
    assert(performance.now() < timeout,'Expected a diagnostics request');
    await sleep(20);
  }
}

test('a fresh install sets the publisher endpoint once, while an explicit opt-out survives reinstall',async t => {
  const {directory} = await fixture(t,()=>assert.fail('installation must not send a report'));
  const enabled = {enabled:true,endpoint:publicReportingEndpoint};
  assert.deepEqual(await initializeReporting(directory,{fresh:true}),enabled);
  const file = path.join(directory,'diagnostic-reporting','state.json');
  const original = await readFile(file,'utf8');
  assert.deepEqual(await initializeReporting(directory,{fresh:false}),enabled);
  assert.equal(await readFile(file,'utf8'),original);
  assert.deepEqual(await initializeReporting(directory,{fresh:false,disable:true}),{enabled:false});
  assert.deepEqual(await initializeReporting(directory,{fresh:true}),{enabled:false});
  await configureReporting(directory,publicReportingEndpoint);
  assert.deepEqual(await reportingStatus(directory),enabled);
});

test('upgrading an unconfigured host, opting out at setup and disabling before install all stay off',async t => {
  const {directory} = await fixture(t,()=>assert.fail('unexpected delivery'));
  const upgrade = path.join(directory,'legacy');
  const optOut = path.join(directory,'opt-out');
  const disabled = path.join(directory,'disabled');
  assert.deepEqual(await initializeReporting(upgrade,{fresh:false}),{enabled:false});
  assert.deepEqual(await initializeReporting(optOut,{fresh:true,disable:true}),{enabled:false});
  await configureReporting(disabled,null);
  for (const dir of [upgrade,optOut,disabled]) {
    assert.deepEqual(await initializeReporting(dir,{fresh:true}),{enabled:false});
  }
});

test('installers preserve a custom destination and cannot race an explicit disable',async t => {
  const {directory,endpoint} = await fixture(t,()=>assert.fail('unexpected delivery'));
  await configureReporting(directory,endpoint);
  for (const fresh of [false,true]) {
    assert.deepEqual(await initializeReporting(directory,{fresh}),{enabled:true,endpoint});
  }
  const other = path.join(directory,'concurrent');
  await Promise.all([initializeReporting(other,{fresh:true}),configureReporting(other,null)]);
  assert.deepEqual(await reportingStatus(other),{enabled:false});
});

test('uninstalled clients stay offline and only fixed wire fields leave an enabled host',async t => {
  const received: Record<string,unknown>[] = [];
  const f = await fixture(t,(b,res,req) => {
    assert.equal(req.method,'POST');
    assert.equal(req.url,'/v1/diagnostics');
    assert.equal(req.headers.authorization,undefined);
    received.push(b);
    res.writeHead(204).end();
  });
  assert.deepEqual(await reportingStatus(f.directory),{enabled:false});
  const c = f.client();
  c.record('desktop.driver.unavailable');
  await sleep(230);
  assert.deepEqual(await readdir(f.directory),[]);
  await configureReporting(f.directory,f.endpoint);
  assert.deepEqual(await reportingStatus(f.directory),{enabled:true,endpoint:f.endpoint});
  await sleep(230);
  assert.equal(received.length,0);
  c.record('browser.transport.unavailable');
  c.record('sensitive page title' as never);
  c.record('desktop.observe.after-input');
  c.record('desktop.observe.after-input');
  await until(() => received.length > 0);
  const {batchId,...wire} = received[0];
  assert.match(String(batchId),/^[\da-f-]{36}$/);
  assert.deepEqual(wire,{schemaVersion:1,component:'desktop',version:'0.6.7',rule:'desktop.observe.after-input',count:2});
  if (process.platform !== 'win32') {
    const s = await stat(path.join(f.directory,'diagnostic-reporting/state.json'));
    assert.equal(s.mode & 0o777,0o600);
  }
});

test('a lost ACK survives process replacement; retries reuse the immutable batch ID and count', async t => {
  const received: Record<string,unknown>[] = [];
  const f = await fixture(t,(b,res) => {
    received.push(b);
    if (received.length === 1) res.destroy(); else res.writeHead(204).end();
  });
  await configureReporting(f.directory,f.endpoint);
  const first = f.client('browser');
  first.record('browser.transport.unavailable');
  await until(() => received.length === 1);
  first.close();
  f.client('browser'); // Startup must drain already persisted batches without an incoming observation.
  await until(() => received.length >= 2);
  assert.deepEqual(received[1],received[0]);
  assert.equal(received[0].count,1);
  assert.equal(new Set(received.map(b => b.batchId)).size,1);
});

test('disabling waits for the current attempt, removes undelivered observations and blocks replay after re-enable',async t => {
  const received: Record<string,unknown>[] = [];
  let release: ServerResponse | undefined;
  const f = await fixture(t,(b,res) => {
    received.push(b);
    if (received.length === 1) release = res; else res.writeHead(204).end();
  });
  await configureReporting(f.directory,f.endpoint);
  const client = f.client();
  client.record('desktop.driver.unavailable');
  await until(() => release !== undefined);
  const disabling = configureReporting(f.directory,null);
  release!.writeHead(503).end();
  await disabling;
  assert.deepEqual(await reportingStatus(f.directory),{enabled:false});
  client.record('desktop.driver.unavailable');
  await sleep(200);
  await configureReporting(f.directory,f.endpoint);
  await sleep(1350);
  assert.equal(received.length,1);
  client.record('desktop.sequence.acknowledged-unknown');
  await until(() => received.length >= 2);
  assert.equal(received[1].rule,'desktop.sequence.acknowledged-unknown');
  assert.notEqual(received[1].batchId,received[0].batchId);
});

test('a second live host shares the outbox without losing or replaying confirmed batches',async t => {
  const received: Record<string,unknown>[] = [];
  const f = await fixture(t,(b,res) => { received.push(b); res.writeHead(204).end(); });
  await configureReporting(f.directory,f.endpoint);
  const desktop = f.client(), browser = f.client('browser');
  for (let i=0;i<20;i++) {
    desktop.record('desktop.driver.unavailable');
    browser.record('browser.transport.unavailable');
  }
  await until(() => received.length >= 2);
  assert.deepEqual(received.map(b => [b.component,b.count]).sort(),[['browser',20],['desktop',20]]);
  assert.equal(new Set(received.map(b => b.batchId)).size,2);
});

test('rejects credentials, insecure remote hosts and ambiguous endpoints before enabling',async t => {
  const f = await fixture(t,(_,res) => res.writeHead(500).end());
  for (const url of ['http://example.org','https://user@a.example/a','https://a.example/path?','https://a.example/#hash',
    'file:///path','http://localhost:3000','http://2130706433/','https://@a.example/path','https://foo\\bar']) {
    await assert.rejects(configureReporting(f.directory,url));
  }
  assert.deepEqual(await reportingStatus(f.directory),{enabled:false});
});

test('a delivery redirect cannot forward a report; changing the endpoint discards the old queue',async t => {
  const paths: string[] = [];
  const f = await fixture(t,(_,res,req) => {
    paths.push(req.url!);
    if (req.url === '/v1/diagnostics') res.writeHead(307,{location:'/other'}).end();
    else res.writeHead(204).end();
  });
  await configureReporting(f.directory,f.endpoint);
  const c = f.client();
  c.record('desktop.driver.unavailable');
  await until(() => paths.length > 0);
  await configureReporting(f.directory,new URL('/replacement',f.endpoint).href);
  await sleep(1400);
  assert.deepEqual(paths,['/v1/diagnostics']);
  c.record('desktop.observe.after-input');
  await until(() => paths.length === 2);
  assert.deepEqual(paths,['/v1/diagnostics','/replacement']);
});
