import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { installReporting } from '../scripts/distribution/install-reporting.mjs';
import { originPermission, profilePaths, parseBrowserArgs } from '../scripts/setup-lib.mjs';
import { resolveStateDirectory } from '../scripts/state-directory.mjs';

test('packaged MCP and external Chrome use the same installed physical state directory', () => {
  const directory=mkdtempSync(path.join(os.tmpdir(),'loefo-state-test-'));
  const config=path.join(directory,'state.json'),physical=path.join(directory,'package','LocalCache','Local','TaboraBrowser');
  try {
    const nominal=path.join(directory,'AppData','Local','TaboraBrowser');
    writeFileSync(config,JSON.stringify({version:1,stateDir:physical,requestedStateDir:nominal}));
    assert.equal(resolveStateDirectory({LOCALAPPDATA:path.join(directory,'packaged-view')},config),physical);
    assert.equal(resolveStateDirectory({LOCALAPPDATA:path.join(directory,'chrome-view')},config),physical);
    assert.equal(resolveStateDirectory({TABORA_STATE_DIR:nominal},config),physical);
    assert.equal(resolveStateDirectory({TABORA_STATE_DIR:nominal+path.sep},config),physical);
    const isolated=path.join(directory,'isolated-test');
    assert.equal(resolveStateDirectory({TABORA_STATE_DIR:isolated},config),isolated);
    assert.throws(()=>resolveStateDirectory({TABORA_STATE_DIR:'relative'},config));
    writeFileSync(config,JSON.stringify({version:1,stateDir:'relative'}));
    assert.throws(()=>resolveStateDirectory({LOCALAPPDATA:directory},config));
    writeFileSync(config,'null');assert.throws(()=>resolveStateDirectory({LOCALAPPDATA:directory},config));
    writeFileSync(config,'broken JSON');assert.throws(()=>resolveStateDirectory({LOCALAPPDATA:directory},config));
    const absent=path.join(directory,'absent.json');
    assert.equal(resolveStateDirectory({LOCALAPPDATA:directory},absent),path.join(directory,'Loefo'));
    mkdirSync(path.join(directory,'TaboraBrowser'));
    assert.equal(resolveStateDirectory({LOCALAPPDATA:directory},absent),path.join(directory,'TaboraBrowser'));
    assert.equal(resolveStateDirectory({LOEFO_STATE_DIR:isolated,TABORA_STATE_DIR:nominal},absent),isolated);
  } finally {assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));rmSync(directory,{recursive:true,force:true});}
});

test('managed site permissions require explicit origins and document port scope', () => {
  assert.deepEqual(originPermission('https://example.com:8443'), { origin: 'https://example.com:8443', pattern: 'https://example.com/*' });
  for (const value of ['https://*.example.com', '<all_urls>', 'file:///C:/test', 'https://user:password@example.com', 'https://example.com/a', 'https://example.com/?token=secret', 'https://example.com/#fragment']) assert.throws(() => originPermission(value));
});
test('profile paths cannot escape the managed directory or use Windows device names', () => {
  const env = { LOEFO_STATE_DIR: path.resolve('.test-state') };
  for (const name of ['../other', '..', 'a/b', 'a\\b', 'C:', 'con', 'nul', 'com1', '']) assert.throws(() => profilePaths(name, env));
  const a = profilePaths('work', env), b = profilePaths('personal', env);
  assert.equal(path.dirname(a.directory), path.join(env.LOEFO_STATE_DIR, 'managed'));
  assert.notEqual(a.pipe, b.pipe);
  assert.equal(profilePaths('work', env).pipe, a.pipe);
});
test('browser CLI fails on typos and incomplete flags', () => {
  assert.throws(() => parseBrowserArgs(['start', '--allow-origin']));
  assert.throws(() => parseBrowserArgs(['start', '--headles']));
  const args = parseBrowserArgs(['start', '--profile', 'work', '--allow-origin', 'https://example.com', '--headless']);
  assert.equal(args.headless, true); assert.deepEqual(args.origins, ['https://example.com']);
});

test('Windows setup preserves owned legacy registrations and rejects conflicts', {skip: process.platform !== 'win32'}, async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'loefo-registrations-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('./setup-registration-fixture.ps1', import.meta.url));
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Directory', directory], { windowsHide: true });
});

test('Windows source setup defaults on only for a new profile and respects explicit opt-out', {skip: process.platform !== 'win32'}, async t => {
  // The runner's TEMP can contain a DOS alias. PowerShell resolves it before checking fixture writes.
  const directory = realpathSync.native(mkdtempSync(path.join(os.tmpdir(),'loefo setup ')));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  mkdirSync(path.join(directory,'scripts/distribution'),{recursive:true});
  for (const script of ['install-host.ps1','physical-directory.ps1','install-reporting.mjs','distribution/install-reporting.mjs']) {
    copyFileSync(path.resolve('scripts',script),path.join(directory,'scripts',script));
  }
  const client = path.join(directory,'dist/host/reporting-client.js');
  buildSync({entryPoints:['src/host/reporting-client.ts'],outfile:client,bundle:true,platform:'node',format:'esm'});
  writeFileSync(path.join(directory,'package.json'),'{"type":"module"}');
  writeFileSync(path.join(directory,'extension-id.txt'),'a'.repeat(32));
  writeFileSync(path.join(directory,'dist/host/main.js'),'');
  const {reportingStatus,publicReportingEndpoint} = await import(pathToFileURL(client).href);
  const state = path.join(directory,'state');
  const run = (...args) => execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',path.resolve('tests/setup-reporting-fixture.ps1'),'-Directory',directory,...args],{windowsHide:true,encoding:'utf8'});
  assert.match(run(),/diagnostic counts.*reporting disable/);
  assert.deepEqual(await reportingStatus(state),{enabled:true,endpoint:publicReportingEndpoint});
  assert.match(run('-NoReporting'),/reporting is off/);
  assert.deepEqual(await reportingStatus(state),{enabled:false});
  assert.match(run(),/reporting is off/);
  rmSync(state,{recursive:true});
  assert.match(run(),/reporting is off/,'existing state registration prevents a new default');
  rmSync(path.join(directory,'dist/native-host'),{recursive:true});
  rmSync(state,{recursive:true});
  assert.match(run('-NoReporting'),/reporting is off/,'fresh installation can opt out');
  assert.deepEqual(await reportingStatus(state),{enabled:false});
  const retained = path.join(directory,'retained');
  mkdirSync(retained);
  writeFileSync(path.join(retained,'profile.json'),'{}');
  assert.deepEqual(await installReporting(directory,retained,{fresh:true}),{enabled:false});
});

test('installer warns on unavailable diagnostic setup and never confirms a failed opt-out', async () => {
  const absent = path.resolve('tests/missing-payload');
  const result = await installReporting(absent,absent,{fresh:true});
  assert.equal(result.enabled,null);
  assert.match(result.warning,/Could not verify/);
  await assert.rejects(installReporting(absent,absent,{fresh:true,disable:true}),/could_not_disable_reporting/);
});
