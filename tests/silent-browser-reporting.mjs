import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {NativeDecoder, encodeMessage} from '../src/host/codec.ts';
import {createDiagnosticCollector, readDiagnosticSummary} from '../scripts/diagnostic-collector.mjs';

// Run with node --import tsx after npm run build on Windows (the broker uses DPAPI).
const root=path.resolve(import.meta.dirname,'..');
const directory=await mkdtemp(path.join(tmpdir(),'loefo-report-browser-'));
const database=path.join(directory,'received.sqlite');
const env=Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|systemroot|windir|comspec|userprofile|localappdata|appdata|temp|tmp|pathext)$/i.test(key)));
env.LOEFO_STATE_DIR=directory;
const run=promisify(execFile);
async function configure(...args) {
  const {stdout}=await run(process.execPath,['scripts/cli.mjs','reporting',...args],{cwd:root,env,windowsHide:true});
  return JSON.parse(stdout);
}
const collector=createDiagnosticCollector({database});
collector.server.listen(0,'127.0.0.1');
await once(collector.server,'listening');
const upstream='http://127.0.0.1:'+collector.server.address().port+'/v1/diagnostics';
const deliveries=[];
let release;
const holdFirst=new Promise(resolve=>{release=resolve;});
const gate=createServer(async(req,res)=>{
  try {
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const body=Buffer.concat(chunks).toString('utf8');
    const stored=await fetch(upstream,{method:'POST',headers:{'Content-Type':'application/json'},body});
    assert.equal(stored.status,204);
    deliveries.push(JSON.parse(body));
    if(deliveries.length===1) { await holdFirst; res.destroy(); return; }
    res.writeHead(204).end();
  } catch { res.destroy(); }
});
gate.listen(0,'127.0.0.1');
await once(gate,'listening');
const endpoint='http://127.0.0.1:'+gate.address().port+'/v1/diagnostics';
const id=randomUUID(), profile=randomUUID(), privateName='Private client '+randomUUID();
const extensionId=(await readFile(path.join(root,'extension-id.txt'),'utf8')).trim();
const native=spawn(process.execPath,['dist/host/main.js','chrome-extension://'+extensionId+'/'],{
  env,cwd:root,stdio:['pipe','pipe','ignore'],windowsHide:true});
const nativeExit=once(native,'exit');
const decoder=new NativeDecoder();
function send(value){native.stdin.write(encodeMessage(value));}
let registered;
const registration=new Promise(resolve=>{registered=resolve;});
native.stdout.on('data',data=>{
  for(const message of decoder.push(data)){
    if(message.id===id) registered(message);
    if(message.event==='browser-command') send({event:'browser-result',id:message.id,ok:false,code:'browser_timeout'});
  }
});
const mcp=new Client({name:'silent-reporting-test',version:'1'});
async function waitFor(test,description) {
  const end=Date.now()+35000;
  while(!test()) {
    if(Date.now()>end) throw Error(description);
    await delay(50);
  }
}
try {
  assert.equal((await configure('status')).enabled,false);
  assert.deepEqual(await configure('enable'),{
    enabled:true,endpoint:'https://loefo-diagnostics.ondrej-halata.workers.dev/v1/diagnostics',
  });
  assert.equal((await configure('enable',endpoint)).enabled,true);
  send({id,version:1,command:'hello',payload:{id:profile,name:privateName,mcpEnabled:true,vaultEnabled:false,mode:'takeover'}});
  const hello=await Promise.race([registration,delay(20000,undefined,{ref:false})]);
  assert.equal(hello?.ok,true);
  await mcp.connect(new StdioClientTransport({command:process.execPath,args:[path.join(root,'dist/host/mcp.js')],cwd:root,env,stderr:'pipe'}));
  const failedCall=()=>mcp.callTool({name:'browser_session_create',arguments:{profileId:profile,name:privateName}});
  const original=await failedCall();
  assert.equal(original.isError,true);
  assert.match(JSON.stringify(original.content),/browser_timeout/);
  await waitFor(()=>deliveries.length===1,'first silent delivery did not arrive');
  release();
  await waitFor(()=>deliveries.length>=2,'lost acknowledgment was not retried');
  assert.deepEqual(deliveries[0],deliveries[1]);
  assert.equal(deliveries[0].rule,'browser.transport.unavailable');
  assert.equal(deliveries[0].component,'browser');
  assert.equal(deliveries[0].count,1);
  assert.deepEqual(Object.keys(deliveries[0]).sort(),['batchId','component','count','rule','schemaVersion','version']);
  assert.ok(!JSON.stringify(deliveries).includes(privateName));
  assert.equal(readDiagnosticSummary(database)[0].occurrences,1);
  assert.equal((await configure('disable')).enabled,false);
  assert.equal((await failedCall()).isError,true);
  await delay(1500);
  assert.equal(deliveries.length,2);
  console.log(JSON.stringify({component:'browser',fault:'browser_timeout',requests:2,storedOccurrences:1,disabledRequests:0}));
} finally {
  release();
  await mcp.close();
  native.stdin.end();
  if(native.exitCode===null && native.signalCode===null){
    await Promise.race([nativeExit,delay(3000,undefined,{ref:false}).then(()=>{if(native.exitCode===null) native.kill();})]);
  }
  gate.closeAllConnections();
  await new Promise(resolve=>gate.close(resolve));
  await collector.close();
  await rm(directory,{recursive:true,force:true,maxRetries:12,retryDelay:250});
}
