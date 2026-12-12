import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {build} from 'esbuild';

const root=path.resolve(import.meta.dirname,'../..');
const version=JSON.parse(await readFile(path.join(root,'package.json'),'utf8')).version;
const stage=await mkdtemp(path.join(tmpdir(),'loefo-reporting-'));
const exec=promisify(execFile);
const docker=async (...args)=>(await exec('docker',args,{windowsHide:true,timeout:45000})).stdout.trim();
const clients=new Set();
let container;
const guest=(...args)=>docker('exec',container,...args);
const command='/tmp/loefo-diagnostic/work/lib/cli.mjs';
const broken='/tmp/loefo-diagnostic/missing/lib/cli.mjs';
const collector='/tmp/loefo-diagnostic/collector.mjs';
const database='/tmp/loefo-diagnostic/batches.sqlite';
const endpoint='http://127.0.0.1:4827/v1/diagnostics';
const config=(...args)=>guest('env','-u','DISPLAY','-u','DBUS_SESSION_BUS_ADDRESS','node',command,'reporting',...args);
const summary=async()=>JSON.parse(await guest('node',collector,'summary',database));
const tinyWindow=`
import ctypes
gtk = ctypes.CDLL('libgtk-3.so.0')
ptr = ctypes.c_void_p
gtk.gtk_init(None, None)
gtk.gtk_window_new.restype = ptr
gtk.gtk_window_set_title.argtypes = [ptr, ctypes.c_char_p]
gtk.gtk_button_new_with_label.restype = ptr
gtk.gtk_container_add.argtypes = [ptr, ptr]
gtk.gtk_widget_show_all.argtypes = [ptr]
window = gtk.gtk_window_new(0)
gtk.gtk_window_set_title(window, b'Loefo reporting QA')
button = gtk.gtk_button_new_with_label(b'Small accessible fixture')
gtk.gtk_container_add(window, button)
gtk.gtk_widget_show_all(window)
gtk.gtk_main()
`;

async function until(read, accept, expectation) {
  const deadline=Date.now()+25000;
  while(Date.now()<deadline) {
    const value=await read();
    if(accept(value)) return value;
    await delay(200);
  }
  throw Error('Timed out waiting for '+expectation);
}

async function connect(entrypoint) {
  const client=new Client({name:'loefo-silent-reporting-test',version:'1'});
  clients.add(client);
  await client.connect(new StdioClientTransport({command:'docker',
    args:['exec','-i',container,'worker-session','node',entrypoint,'mcp'],stderr:'ignore'}));
  return client;
}

async function call(client,name,args={},expectedError) {
  const reply=await client.callTool({name,arguments:args});
  const body=JSON.parse(reply.content.find(part=>part.type==='text').text);
  assert.equal(!!reply.isError,!!expectedError);
  if(expectedError) assert.equal(body.code,expectedError);
  return body;
}

try {
  const bundle=path.join(stage,'cli.mjs');
  await build({absWorkingDir:root,entryPoints:['desktop/src/cli.ts'],outfile:bundle,platform:'node',target:'node22',
    format:'esm',bundle:true,banner:{js:"import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);"},
    define:{__LOEFO_DESKTOP_VERSION__:JSON.stringify(version)}});
  const image=await docker('image','inspect','--format','{{.Id}}','worker-desktop:0.2.0');
  container=await docker('run','--detach','--rm','--network','none','--no-healthcheck','--shm-size','256m',
    '--label','loefo.test=silent-diagnostics','--tmpfs','/run/worker-session:rw,uid=1000,gid=1000,mode=0700',
    image,'sleep','300');
  assert.match(container,/^[0-9a-f]{64}$/);
  await guest('mkdir','-p',path.posix.dirname(command),path.posix.dirname(broken));
  await docker('cp',bundle,container+':'+command);
  await guest('cp',command,broken);
  await guest('ln','-s','/opt/loefo/bin','/tmp/loefo-diagnostic/work/bin');
  await docker('cp',path.join(root,'scripts/diagnostic-collector.mjs'),container+':'+collector);
  await docker('exec','-d',container,'node',collector,'serve',database,'4827');
  await until(()=>summary().catch(()=>undefined),Array.isArray,'loopback SQLite collector');
  assert.deepEqual(JSON.parse(await config('status')),{enabled:false});
  await until(()=>guest('worker-session','wmctrl','-lx').catch(()=>''),value=>/mousepad/i.test(value),'the Linux desktop');
  await guest('worker-session','node',command,'allow');

  const missingDriver=await connect(broken);
  assert.ok(!(await missingDriver.listTools()).tools.some(tool=>/report|diagnostic/i.test(tool.name)));
  await call(missingDriver,'desktop_windows',{},'driver_unavailable');
  await delay(600);
  assert.deepEqual(await summary(),[]);
  assert.deepEqual(JSON.parse(await config('enable')),{enabled:true,endpoint:'https://loefo-diagnostics.ondrej-halata.workers.dev/v1/diagnostics'});
  assert.deepEqual(JSON.parse(await config('enable',endpoint)),{enabled:true,endpoint});
  await call(missingDriver,'desktop_windows',{},'driver_unavailable');
  await until(summary,rows=>rows.some(row=>row.rule==='desktop.driver.unavailable' && row.occurrences===1),
    'automatic report from the running MCP server');
  await missingDriver.close(); clients.delete(missingDriver);

  const working=await connect(command);
  await docker('exec','-d',container,'worker-session','python3','-c',tinyWindow);
  const editor=await until(async()=>{
    const {windows}=await call(working,'desktop_windows');
    return windows.find(window=>window.title==='Loefo reporting QA');
  },Boolean,'a complete accessible test window');
  async function keyAndRead() {
    const initially=await call(working,'desktop_observe',{windowId:editor.id,focus:true});
    const action=await call(working,'desktop_key',{windowId:editor.id,observationId:initially.observationId,key:'End'});
    assert.equal(action.postObservation,'observed');
    assert.equal(action.truncated,false);
    await call(working,'desktop_observe',{windowId:editor.id});
  }
  await keyAndRead();
  const enabled=await until(summary,rows=>rows.some(row=>row.rule==='desktop.observe.after-input' && row.occurrences===1),
    'the same-window read candidate');
  assert.equal(enabled.length,2);
  assert.ok(enabled.every(row=>row.component==='desktop' && row.version===version && row.batches===1));
  assert.deepEqual(JSON.parse(await config('disable')),{enabled:false});
  await keyAndRead();
  await delay(900);
  assert.deepEqual(await summary(),enabled);
  console.log(JSON.stringify({version,externalNetwork:false,disabledBefore:true,hotEnable:true,hotDisable:true,rows:enabled},null,2));
} finally {
  try { await Promise.allSettled(Array.from(clients,client=>client.close())); }
  finally {
    if(container && /^[0-9a-f]{64}$/.test(container)) await docker('rm','-f',container);
    await rm(stage,{recursive:true,force:true});
  }
}
