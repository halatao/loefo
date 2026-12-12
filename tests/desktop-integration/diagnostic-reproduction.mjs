import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';

const [cli, output] = process.argv.slice(2);
const execute = promisify(execFile);
await execute(cli, ['allow']);
const client = new Client({name:'loefo-diagnostic-reproduction', version:'1'});
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|HOME|USER|LANG|LC_ALL|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_SESSION_TYPE|AT_SPI_BUS_ADDRESS|NO_AT_BRIDGE|GDK_BACKEND)$/.test(key)));
async function call(name, args={}) {
  const result = await client.callTool({name, arguments:args});
  const body = result.structuredContent ?? JSON.parse(result.content.find(item=>item.type==='text').text);
  if (result.isError && name !== 'desktop_sequence') {
    const code=typeof body.code==='string' && /^[a-z_]{1,60}$/.test(body.code) ? body.code : 'unknown';
    throw Error(name+' failed: '+code);
  }
  return {body,ok:!result.isError};
}
async function windowMatching(predicate) {
  const deadline = Date.now()+12000;
  while (Date.now() < deadline) {
    const window = (await call('desktop_windows')).body.windows.find(predicate);
    if (window) return window;
    await delay(80);
  }
  throw Error('Expected Mousepad window did not appear');
}
try {
  await client.connect(new StdioClientTransport({command:cli,args:['mcp'],env,stderr:'ignore'}));
  const editor = await windowMatching(w=>w.title.includes('loefo-report-fixture.txt'));
  const {body:initial} = await call('desktop_observe',{windowId:editor.id,focus:true});
  const steps = [{key:'End'},{key:'Ctrl+Shift+s'}];
  const {ok,body} = await call('desktop_sequence',{
    windowId:editor.id,observationId:initial.observationId,steps,
  });
  await windowMatching(w=>w.focused && w.pid===editor.pid && w.id!==editor.id && /save/i.test(w.title));
  assert.equal(body.completedSteps,steps.length);
  assert.equal(body.uncertainStep,undefined);
  const common = {job:'save-as',employee:'fixture',seq:1,tool:'desktop_sequence'};
  const events = [
    {...common,event:'rpc-start',steps:steps.length},
    {...common,event:'rpc-end',ok,code:body.code,completedSteps:body.completedSteps,
      uncertainStep:body.uncertainStep,postObservation:body.postObservation},
  ];
  if (ok) {
    assert.ok(['verified','dispatched'].includes(body.outcome));
  } else {
    assert.equal(body.code,'action_outcome_unknown');
    assert.ok(body.postObservation===undefined || body.postObservation==='unavailable');
  }
  await writeFile(output,JSON.stringify({result:ok?'healthy':'confirmed',requested:steps.length,
    acknowledged:body.completedSteps,dialogOpened:true,events}),{flag:'wx'});
} finally { await client.close(); }
