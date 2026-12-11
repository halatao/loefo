import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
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
