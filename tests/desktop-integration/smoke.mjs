import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';

const [cli, directory, installer] = process.argv.slice(2);
const control = command => execFileSync(cli, [command], { encoding: 'utf8' });
const reporting = (...args) => JSON.parse(execFileSync(cli, ['reporting', ...args], {encoding:'utf8'}));
const reinstall = (...args) => execFileSync('bash',[installer,'none',...args]);
assert.deepEqual(reporting('status'), {enabled:true,endpoint:'https://loefo-diagnostics.ondrej-halata.workers.dev/v1/diagnostics'});
const selfHosted=reporting('enable','http://127.0.0.1:4827/v1/diagnostics');
reinstall();
assert.deepEqual(reporting('status'),selfHosted);
reinstall('--no-reporting');
assert.deepEqual(reporting('status'), {enabled:false});
const enabled = reporting('enable');
assert.deepEqual(enabled, {enabled:true,endpoint:'https://loefo-diagnostics.ondrej-halata.workers.dev/v1/diagnostics'});
assert.deepEqual(reporting('status'), enabled);
assert.deepEqual(reporting('disable'), {enabled:false});
reinstall();
assert.deepEqual(reporting('status'), {enabled:false});
const child = spawn(cli, ['mcp'], { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: child.stdout });
const pending = new Map();
let next = 0;
lines.on('line', line => {
  const response = JSON.parse(line);
  const waiter = pending.get(response.id);
  if (!waiter) return;
  pending.delete(response.id);
  clearTimeout(waiter.timer);
  if (response.error) waiter.reject(Error(JSON.stringify(response.error)));
  else waiter.resolve(response.result);
});
child.on('exit', (code, signal) => {
  for (const waiter of pending.values()) {
    clearTimeout(waiter.timer);
    waiter.reject(Error(`MCP exited with ${code ?? signal}`));
  }
});
function send(message) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}
function request(method, params) {
  const id = ++next;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(`${method} timed out`)), 30000);
    pending.set(id, { resolve, reject, timer });
    send({ id, method, params });
  });
}
const call = (name, args = {}) => request('tools/call', { name, arguments: args });
function data(result) {
  const text = result.content.find(block => block.type === 'text')?.text;
  assert.ok(!result.isError, text);
  return result.structuredContent ?? JSON.parse(text);
}
const observe = (windowId, focus = false) => call('desktop_observe', { windowId, focus }).then(data);
try {
  await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'loefo-release-test', version: '1' } });
  send({ method: 'notifications/initialized' });
  assert((await request('tools/list', {})).tools.some(t => t.name === 'desktop_screenshot'));
  assert((await call('desktop_windows')).isError);
  control('allow');
  const { windows } = data(await call('desktop_windows'));
  const editor = windows.find(w => w.title === 'Loefo QA editor');
  const visual = windows.find(w => w.title === 'Loefo QA visual');
  assert.ok(editor && visual, 'both fixture windows must be discoverable');

  await observe(editor.id, true);
  const started = data(await call('desktop_observe'));
  assert.equal(started.window.id, editor.id);
  const entry = started.elements.find(element => element.role === 'text' && element.name === 'Document');
  assert.ok(entry, 'the GTK text view must be exposed through AT-SPI');
  const sentence = 'Příliš žluťoučký kůň úpěl ďábelské ódy.';
  const edit = data(await call('desktop_type', { windowId: editor.id, observationId: started.observationId, elementIndex: entry.index, text: sentence }));
  assert(edit.elements.some(e => e.text === sentence), 'the edit must be visible in the GTK accessibility tree');
  assert((await call('desktop_key', { windowId: editor.id, observationId: started.observationId, key: 'Ctrl+s' })).isError);
  const newline = await call('desktop_type', { windowId: editor.id, observationId: edit.observationId, text: '\n' });
  assert(newline.isError);
  assert.equal(JSON.parse(newline.content[0].text).code, 'use_separate_key_for_control_character');
  const cursor = data(await call('desktop_key', { windowId: editor.id, observationId: edit.observationId, key: 'Home' }));
  data(await call('desktop_sequence', { windowId: editor.id, observationId: cursor.observationId, steps: [{ key: 'End' }, { key: 'Ctrl+s' }] }));
  assert.equal(await readFile(path.join(directory, 'document.txt'), 'utf8'), sentence);

  const full = await call('desktop_screenshot', { windowId: visual.id, focus: true, format: 'png' });
  data(full);
  const png = Buffer.from(full.content.find(b => b.type === 'image' && b.mimeType === 'image/png').data, 'base64');
  assert(png.length > 256 * 1024, 'expected a genuine image above the Browser transport limit');
  assert(png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')));
  const crop = await call('desktop_screenshot', { format: 'png', crop: { x: 70, y: 60, width: 100, height: 70 }, maxWidth: 390 });
  assert.equal(data(crop).window.id, visual.id);
  const image = Buffer.from(crop.content.find(b => b.type === 'image').data, 'base64');
  const width = image.readUInt32BE(16), height = image.readUInt32BE(20);
  assert.equal(width, 100);
  assert.equal(height, 70);
  data(await call('desktop_click', { windowId: visual.id, observationId: data(crop).observationId, x: Math.round(width * 0.475), y: Math.round(height * 0.5357) }));
  assert.equal(await readFile(path.join(directory, 'clicked.txt'), 'utf8'), 'hit');

  data(await call('desktop_handoff'));
  assert((await call('desktop_screenshot', { windowId: visual.id })).isError);
  control('allow');
  await observe(visual.id, true);
  control('revoke');
  assert((await call('desktop_windows')).isError);
  console.log(`Verified release installation, Czech document, scoped pixel input, a ${png.length}-byte MCP image, stale observations, handoff and revoke.`);
} finally {
  const exited = once(child, 'close');
  child.stdin.end();
  const timer = setTimeout(() => child.kill(), 3000);
  await exited;
  clearTimeout(timer);
}
