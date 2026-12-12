import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify, parseArgs} from 'node:util';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';

const {values} = parseArgs({options: {out: {type:'string'}, runs: {type:'string', default:'20'}, image: {type:'string', default:'worker-desktop:0.2.0'}}});
const runs = Number(values.runs);
assert.ok(Number.isInteger(runs) && runs >= 1 && runs <= 100);
const root = path.resolve(import.meta.dirname, '../..');
const directory = path.resolve(values.out ?? path.join(root, 'reports', 'mousepad-save-' + Date.now()));
await mkdir(path.dirname(directory), {recursive:true});
await mkdir(directory);
await mkdir(path.join(directory,'files'));
const hash = data => createHash('sha256').update(data).digest('hex');
const exec = promisify(execFile);
const docker = async (...args) => (await exec('docker', args, {windowsHide:true, timeout:45000, maxBuffer:4*1024*1024})).stdout.trim();
const imageId = await docker('image','inspect','--format','{{.Id}}',values.image);
const bundle = path.join(root, 'dist/desktop/cli.mjs');
const report = {startedAt:new Date().toISOString(), imageId, cliSha256:hash(await readFile(bundle)),
  testSha256:hash(await readFile(new URL(import.meta.url))), planned:runs, passed:0, failed:0, results:[]};
const container = await docker('run','--detach','--rm','--network','none','--no-healthcheck','--shm-size','256m',
  '--label','loefo.test=mousepad-save','--tmpfs','/run/worker-session:rw,uid=1000,gid=1000,mode=0700',
  imageId,'sleep',String(180 + runs*120));
assert.match(container,/^[0-9a-f]{64}$/);
const guest = (...args) => docker('exec',container,...args);
const client = new Client({name:'loefo-mousepad-acceptance',version:'1'});
const cli = '/tmp/loefo-mousepad/lib/cli.mjs';
const fixture = '/tmp/loefo-mousepad/documents';
let current;

async function call(name,args={}) {
  const start = performance.now();
  const result = await client.callTool({name,arguments:args},{timeout:30000});
  const body = result.structuredContent ?? JSON.parse(result.content.find(item=>item.type==='text').text);
  current?.calls.push({name,ms:Math.round(performance.now()-start),title:body.window?.title,outcome:body.outcome,
    requestedSteps:name==='desktop_sequence'?args.steps.length:undefined,
    completedSteps:body.completedSteps,uncertainStep:body.uncertainStep,postObservation:body.postObservation,
    reason:body.reason,error:body.code});
  if(result.isError) throw Error(name+' '+JSON.stringify(body));
  return body;
}

async function until(read, predicate, description) {
  const deadline=performance.now()+8000;
  let value;
  do {
    value=await read();
    if(predicate(value)) return value;
    await delay(80);
  } while(performance.now()<deadline);
  throw Error('Timed out waiting for '+description);
}
const windows=async()=>(await call('desktop_windows')).windows;
const observe=(windowId,focus=false)=>call('desktop_observe',{windowId,focus});
const bound=(s)=>({windowId:s.window.id,observationId:s.observationId});
function checkReceipt(body,steps) {
  assert.ok(['verified','dispatched'].includes(body.outcome),'input must have a positive dispatch receipt');
  assert.equal(body.completedSteps,steps);
  assert.equal(body.uncertainStep,undefined);
  assert.ok(['observed','unavailable'].includes(body.postObservation));
  if(body.postObservation==='observed') assert.ok(body.observationId && body.window);
  else assert.equal(body.observationId,undefined);
}

async function run(number) {
  const suffix=String(number).padStart(2,'0');
  const source='source-'+suffix+'.txt', destination='nabidka-'+suffix+'.txt';
  const body=[
    'Nabídka '+suffix+' – cenová kalkulačka',
    'Příliš žluťoučký kůň úpěl ďábelské ódy.',
    '', 'Rozsah: 8–12 hodin při 750 Kč/h.',
    'Poznámka: ověřit měrné jednotky, dopravu a zaokrouhlení.',
  ].join('\n');
  const closingLine='Konec nabídky '+suffix+'.';
  const text=body+'\n'+closingLine+'\n';
  current={number,source,destination,expectedSha256:hash(text),expectedBytes:Buffer.byteLength(text),calls:[]};
  report.results.push(current);
  const start=performance.now();
  let editor;
  try {
    const sentinel='Původní návrh '+suffix;
    await guest('node','-e',"require('fs').writeFileSync(process.argv[1],process.argv[2],{flag:'wx'})",fixture+'/'+source,sentinel);
    await docker('exec','-d',container,'worker-session','mousepad','--disable-server',fixture+'/'+source);
    const found=await until(windows,list=>list.some(w=>w.title.includes(source)),'the new Mousepad document');
    editor=found.find(w=>w.title.includes(source));
    const initial=await observe(editor.id,true);
    const field=initial.elements.find(e=>e.states?.includes('editable') && (e.text===sentinel || e.value===sentinel));
    assert.ok(field,'editable sentinel document missing: '+JSON.stringify(initial.elements.filter(e=>e.states?.includes('editable'))));
    const edit=await call('desktop_type',{...bound(initial),elementIndex:field.index,text:body});
    checkReceipt(edit,1);
    const dirty=edit.window?.id===editor.id && edit.window.title!==initial.window.title ? edit :
      await until(()=>observe(editor.id),s=>s.window.title!==initial.window.title,'modified document title');
    current.cleanTitle=initial.window.title;
    current.modifiedTitle=dirty.window.title;
    const save=await call('desktop_sequence',{...bound(dirty),steps:[
      {key:'Ctrl+End'},{key:'Return'},{text:closingLine},{key:'Return'},{key:'Ctrl+Shift+s'},
    ]});
    checkReceipt(save,5);
    const dialogList=await until(windows,list=>list.some(w=>w.pid===editor.pid && w.id!==editor.id && w.focused && /save/i.test(w.title)),'Save As dialog');
    const dialog=dialogList.find(w=>w.pid===editor.pid && w.id!==editor.id && w.focused && /save/i.test(w.title));
    const naming=await observe(dialog.id);
    current.dialogTitle=naming.window.title;
    const nameField=naming.elements.find(e=>e.states?.includes('editable') && e.states?.includes('focused'));
    assert.ok(nameField,'Save As name entry missing: '+JSON.stringify(naming.elements.filter(e=>e.states?.includes('editable'))));
    const name=await call('desktop_type',{...bound(naming),elementIndex:nameField.index,text:destination});
    checkReceipt(name,1);
    const named=name.observationId?name:await observe(dialog.id);
    const confirm=await call('desktop_sequence',{...bound(named),steps:[{key:'End'},{key:'Return'}]});
    checkReceipt(confirm,2);
    const data=await until(()=>guest('node','-e',"try{console.log(require('fs').readFileSync(process.argv[1]).toString('base64'))}catch(e){if(e.code!=='ENOENT')throw e}",fixture+'/'+destination),
      value=>value.length>0,'the saved file');
    const bytes=Buffer.from(data,'base64');
    current.actualSha256=hash(bytes);
    current.actualBytes=bytes.length;
    await writeFile(path.join(directory,'files',destination),bytes,{flag:'wx'});
    assert.deepEqual(bytes,Buffer.from(text,'utf8'),'Saved bytes differ');
    const savedTitle=await until(windows,list=>list.some(w=>w.id===editor.id&&w.title.includes(destination)&&!w.title.startsWith('*')),'saved document title');
    current.savedTitle=savedTitle.find(w=>w.id===editor.id).title;
    assert.equal(current.calls.filter(entry=>entry.name==='desktop_type').length,2);
    assert.equal(current.calls.filter(entry=>entry.name==='desktop_sequence').length,2);
    current.passed=true;
    report.passed++;
  } catch(error) {
    current.error=error.message;
    report.failed++;
    throw error;
  } finally {
    current.elapsedMs=Math.round(performance.now()-start);
    await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2)+'\n');
    if(editor) await guest('worker-session','wmctrl','-ic',String(editor.id)).catch(()=>{});
    console.log(number+'/'+runs+' '+(current.passed?'pass':current.error));
    current=undefined;
  }
}

try {
  await guest('mkdir','-p','/tmp/loefo-mousepad/lib',fixture);
  await guest('ln','-s','/opt/loefo/bin','/tmp/loefo-mousepad/bin');
  await docker('cp',bundle,container+':'+cli);
  assert.equal(await guest('node','-e',"console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync(process.argv[1])).digest('hex'))",cli),report.cliSha256);
  await until(async()=>guest('worker-session','wmctrl','-l').catch(()=>''),value=>/mousepad/i.test(value),'the isolated X11 session');
  await guest('worker-session','node',cli,'allow');
  await client.connect(new StdioClientTransport({command:'docker',args:['exec','-i',container,'worker-session','node',cli,'mcp'],stderr:'ignore'}));
  for(let n=1;n<=runs;n++) await run(n);
  report.status='passed';
} catch(error) {
  report.status='failed';
  report.error=error.message;
  throw error;
} finally {
  report.finishedAt=new Date().toISOString();
  await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2)+'\n');
  await client.close().catch(()=>{});
  await docker('rm','--force',container).catch(error=>{
    if(!String(error.stderr).includes('No such container')) throw error;
  });
}
console.log(path.join(directory,'results.json'));
