import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';

const root=path.resolve(import.meta.dirname,'../..');
const bundle=path.join(root,'dist','desktop','cli.mjs');
const run=promisify(execFile);
const docker=async (...args)=>(await run('docker',args,{timeout:45000,windowsHide:true})).stdout.trim();
const output=path.resolve(process.argv[2]??path.join(root,'reports','click-expect-'+Date.now()));
const image=await docker('image','inspect','--format','{{.Id}}','worker-desktop:0.2.0');
const bundleSha256=createHash('sha256').update(await readFile(bundle)).digest('hex');
const stage=await mkdtemp(path.join(tmpdir(),'loefo-click-'));
const title='Loefo poptávky QA';
const choices=[{id:'detail',role:'heading',text:'Detail poptávky'},{id:'login',role:'heading',text:'Vyžaduje přihlášení'}];
const labels=['Otevřít veřejnou','Otevřít soukromou','Otevřít obojí','Prázdný detail','Odložený detail'];
const html=`<!doctype html><meta charset="utf-8"><title>${title}</title>
<main><h1>Seznam poptávek</h1>${labels.map((s,i)=>'<button data-i="'+i+'">'+s+'</button>').join('')}<section></section></main>
<script>let count=0,timer; const section=document.querySelector('section');
document.addEventListener('click',e=>{if(!e.isTrusted||!e.target.matches('button'))return;
  document.title='${title} '+(++count); clearTimeout(timer); section.replaceChildren();
  const i=Number(e.target.dataset.i);
  const show=s=>{const el=document.createElement('h2');el.textContent=s;section.append(el)};
  if(i===0||i===2)show('Detail poptávky'); if(i===1||i===2)show('Vyžaduje přihlášení');
  if(i===4)timer=setTimeout(()=>show('Detail poptávky'),700);
});</script>`;
await mkdir(output,{recursive:true});
let container,client;
const guest=(...args)=>docker('exec',container,...args);
async function call(name,args={}) {
  const result=await client.callTool({name,arguments:args});
  const body=result.structuredContent??JSON.parse(result.content[0].text);
  assert.ok(!result.isError,JSON.stringify(body));
  return body;
}

try {
  await writeFile(path.join(stage,'index.html'),html);
  container=await docker('run','--detach','--network','none','--no-healthcheck','--shm-size','256m',
    '--label','loefo.test=click-expectation','--tmpfs','/run/worker-session:rw,uid=1000,gid=1000,mode=0700',
    '--mount','type=bind,source='+stage+',target=/fixture,readonly',image,'sleep','600');
  assert.match(container,/^[0-9a-f]{64}$/);
  await guest('mkdir','-p','/tmp/expect/lib','/tmp/expect/profile');
  await guest('ln','-s','/opt/loefo/bin','/tmp/expect/bin');
  await docker('cp',bundle,container+':/tmp/expect/lib/cli.mjs');
  const command=['worker-session','node','/tmp/expect/lib/cli.mjs'];
  const prefs=['termsofuse.bypassNotification=true','browser.aboutwelcome.enabled=false','browser.newtab.preload=false','browser.newtabpage.enabled=false']
    .map(item=>{const [key,value]=item.split('=');return 'user_pref('+JSON.stringify(key)+','+value+');'}).join('\n');
  await guest('node','-e',"require('fs').writeFileSync('/tmp/expect/profile/user.js',process.argv[1])",prefs);
  for(let i=0;;i++) {
    try { if((await guest('worker-session','wmctrl','-lx')).toLowerCase().includes('firefox')) break; } catch {}
    if(i===80) throw Error('Seed desktop did not start');
    await delay(200);
  }
  await guest(...command,'allow');
  await docker('exec','-d',container,'worker-session','worker-browser','--no-remote','--kiosk','--profile','/tmp/expect/profile','file:///fixture/index.html');
  client=new Client({name:'loefo-click-expectation-test',version:'1'});
  await client.connect(new StdioClientTransport({command:'docker',args:['exec','-i',container,...command,'mcp'],stderr:'ignore'}));
  let window;
  for(let i=0;!window;i++) {
    window=(await call('desktop_windows')).windows.find(w=>w.title.includes(title));
    if(i===40) throw Error('Fixture window did not appear');
    if(!window) await delay(150);
  }
  let state=await call('desktop_observe',{windowId:window.id,focus:true});
  const rows=[];
  async function check(button,mode,expectedIds,expectedStatus) {
    const target=state.elements.find(el=>el.role==='push button' && el.name===labels[button]);
    assert.ok(target,labels[button]);
    const expect={anyOf:choices,waitMs:button===4?2000:0};
    const start=performance.now();
    const click=await call('desktop_click',{windowId:window.id,observationId:state.observationId,elementIndex:target.index,...(mode==='expect'?{expect}:{})});
    assert.equal(click.completedSteps,1);
    assert.equal(click.postObservation,'observed');
    state=mode==='expect'?click:await call('desktop_observe',{windowId:window.id});
    const ms=Math.round(performance.now()-start);
    const present=choices.filter(choice=>state.elements.some(el=>el.role===choice.role && (el.name===choice.text||el.text===choice.text))).map(c=>c.id);
    assert.deepEqual(present,expectedIds);
    if(mode==='expect') {
      assert.equal(click.expectation.status,expectedStatus);
      assert.deepEqual(click.expectation.matches.map(m=>m.id),present);
    }
    rows.push({button:labels[button],mode,mcpCallsAfterInitialObservation:mode==='expect'?1:2,ms,
      expectation:click.expectation?.status,internalReads:click.expectation?.reads,found:present});
  }
  for(const order of [['expect','explicit-read'],['explicit-read','expect']]) {
    for(const mode of order) {
      await check(0,mode,['detail'],'matched');
      await check(1,mode,['login'],'matched');
    }
  }
  await check(2,'expect',['detail','login'],'ambiguous');
  await check(3,'expect',[],'not_found');
  await check(4,'expect',['detail'],'matched');
  assert.ok((await guest('worker-session','wmctrl','-l')).includes(title+' '+rows.length+' '),'one trusted UI click per episode');
  const report={image,bundleSha256,rows};
  await writeFile(path.join(output,'result.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log('Passed '+rows.length+' one-click Firefox episodes: '+output);
} finally {
  try { if(client) await client.close(); }
  finally {
    if(container && /^[0-9a-f]{64}$/.test(container)) await docker('rm','-f',container);
    await rm(stage,{recursive:true,force:true});
  }
}
