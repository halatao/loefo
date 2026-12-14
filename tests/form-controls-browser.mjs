import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright';

// This fixture extension has no nativeMessaging permission and never registers a host.
const base=path.resolve('.test-state');await mkdir(base,{recursive:true});
const directory=await mkdtemp(path.join(base,'form-controls-')),extension=path.join(directory,'extension');await mkdir(extension);
const version=JSON.parse(await readFile('package.json','utf8')).version;
await writeFile(path.join(extension,'manifest.json'),JSON.stringify({manifest_version:3,name:'Loefo isolated form tests',version:'1.0.0',permissions:['scripting','tabs','webNavigation','debugger'],host_permissions:['http://127.0.0.1/*'],background:{service_worker:'worker.js',type:'module'}}));
await build({stdin:{contents:`import {createBrowserSession} from './src/extension/session.ts';
const sessions=new Map();globalThis.createFixture=(id,origin,readonly=false)=>{sessions.set(id,createBrowserSession(id,id,true,async()=>({}),()=>({mode:readonly?'readonly':'takeover',vaultEnabled:false}),async tabId=>{const tab=await chrome.tabs.get(tabId);if(new URL(tab.url).origin!==origin)throw Error('out_of_scope');},()=>[origin]));};
globalThis.fixtureCall=async(id,name,input)=>{try{return {ok:true,data:await sessions.get(id).invoke(name,input)};}catch(error){return {ok:false,code:error.code??error.message,details:error.details};}};`,resolveDir:process.cwd(),sourcefile:'form-fixture.ts'},outfile:path.join(extension,'worker.js'),bundle:true,format:'esm',platform:'browser',define:{__LOEFO_BUILD__:JSON.stringify({version,fingerprint:'a'.repeat(64),contractVersion:2})}});
await build({entryPoints:['src/extension/sensor.ts'],outfile:path.join(extension,'sensor.js'),bundle:true,format:'iife',platform:'browser'});
const react=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';
function App(){const [name,setName]=React.useState(''),[checked,setChecked]=React.useState(false);return <section><h1>Controlled form</h1><label>Name<input aria-label="Name" value={name} onChange={e=>setName(e.target.value)}/></label><label id="consent-label"><span className="sr"><input type="checkbox" aria-label="Consent" checked={checked} onChange={e=>setChecked(e.target.checked)}/></span><span className="indicator">Agree</span> <a href="#terms" onClick={()=>window.linkClicks++}>Terms</a></label><output id="model">{name}|{String(checked)}</output><button disabled={!name||!checked}>Submit</button></section>;}createRoot(document.getElementById('app')).render(<App/>);`,resolveDir:process.cwd(),sourcefile:'fixture.jsx',loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser'});
const html=`<!doctype html><style>body{font:16px sans-serif;padding:30px}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);clip-path:inset(50%)}label{display:block;padding:15px;width:400px}.indicator{display:inline-block;padding:10px;border:1px solid}input{padding:8px}dialog{width:550px}#cover{display:none;position:fixed;inset:0;background:#eee;z-index:999}</style><script>window.linkClicks=0</script><dialog open aria-modal="true" aria-label="Form"><div id="app"></div><label id="radio-label"><span class="sr"><input type="radio" aria-label="Radio" name="choice"></span>Radio choice</label><input aria-label="Other radio" type="radio" name="choice" checked><textarea aria-label="Notes">abcdef</textarea><label><span class="sr"><input aria-label="Disabled" type="checkbox" disabled></span>Disabled</label><label><span style="display:none"><input aria-label="Display hidden" type="checkbox"></span>Hidden</label><label><span class="sr" aria-hidden="true"><input aria-label="AX hidden" type="checkbox"></span>AX hidden</label><input class="sr" type="checkbox" aria-label="Unassociated"><label for="ambiguous">First</label><label for="ambiguous">Second</label><input id="ambiguous" class="sr" type="checkbox" aria-label="Ambiguous"><input type="password" aria-label="Password" value="fixture-only"><label inert><span class="sr"><input type="checkbox" aria-label="Inert"></span>Inert</label><label id="replace-label"><span class="sr"><input type="checkbox" aria-label="Rebound"></span>Rebound</label><div id="cover"></div></dialog><script src="/react.js"></script>`;
const terminalHtml=`<!doctype html><title>xterm fixture</title><link rel="stylesheet" href="/xterm.css">
<div id="shell"></div><p id="shell-status" role="status" aria-label="Terminal result">Waiting for explicit Enter</p>
<div id="readonly-shell"></div><div id="private-shell"></div>
<textarea class="xterm-helper-textarea" aria-label="Unrelated hidden field" style="opacity:0"></textarea>
<script src="/xterm.js"></script><script>
function makeTerminal(id,label){
  const terminal=new Terminal({cols:42,rows:3});
  terminal.open(document.getElementById(id));
  terminal.textarea.setAttribute('aria-label',label);
  return terminal;
}
const shell=makeTerminal('shell','Fixture terminal');
globalThis.setTerminalScreenReaderMode=enabled=>{shell.options.screenReaderMode=enabled;};
makeTerminal('readonly-shell','Read-only terminal').textarea.readOnly=true;
makeTerminal('private-shell','Private terminal input').textarea.setAttribute('data-private','');
globalThis.terminalData=[];
// Test xterm's real input events with no backing shell or command execution.
shell.onData(data=>{
  globalThis.terminalData.push(data);
  if(data===String.fromCharCode(13))document.querySelector('#shell-status').textContent='Explicit Enter received';
});
</script>`;
const routes=new Map([
  ['/react.js',['text/javascript',react.outputFiles[0].text]],
  ['/terminal',['text/html',terminalHtml]],
  ['/xterm.js',['text/javascript',await readFile('node_modules/@xterm/xterm/lib/xterm.js')]],
  ['/xterm.css',['text/css',await readFile('node_modules/@xterm/xterm/css/xterm.css')]],
]);
const server=createServer((req,res)=>{const [type,body]=routes.get(req.url)??['text/html',html];res.setHeader('content-type',type);res.end(body);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
let context;const checks=[];const watchdog=setTimeout(()=>{console.error('Form fixture timed out');process.exit(1);},120000);
try{
  context=await chromium.launchPersistentContext(path.join(directory,'chromium'),{channel:'chromium',headless:true,args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`]});
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const page=await context.newPage();await page.goto(origin);await page.getByRole('textbox',{name:'Name',exact:true}).waitFor();
  await page.evaluate(()=>{const label=document.createElement('label');label.textContent='Read-only';const span=document.createElement('span');span.className='sr';const input=document.createElement('input');input.type='checkbox';input.setAttribute('aria-label','Read-only');input.setAttribute('aria-readonly','true');span.append(input);label.append(span);document.querySelector('dialog').append(label);});
  await page.evaluate(()=>{const dialog=document.querySelector('dialog');dialog.close();dialog.showModal();const input=document.createElement('input');input.id='transparent';input.type='checkbox';input.style.opacity='0';input.setAttribute('aria-label','Transparent');dialog.append(input);const label=document.createElement('label');label.htmlFor=input.id;label.textContent='Explicitly associated visible label';dialog.append(label);});
  const tabId=await worker.evaluate(async origin=>(await chrome.tabs.query({})).find(tab=>tab.url===origin+'/').id,origin);
  await worker.evaluate(origin=>globalThis.createFixture('fixture',origin),origin);
  async function call(name,input={},expected){const result=await worker.evaluate(async({name,input})=>globalThis.fixtureCall('fixture',name,input),{name,input});if(expected){assert.equal(result.ok,false,JSON.stringify(result));assert.equal(result.code,expected);return result;}assert(result.ok,JSON.stringify(result));return result.data;}
  const state=()=>call('v2.state',{frameId:0,cursor:0,limit:100,fresh:true});
  const find=(s,name)=>{const matches=s.snapshot.targets.filter(t=>t.name===name&&!['form','main','dialog','region','generic'].includes(t.kind));assert.equal(matches.length,1,name+' must identify one control');return matches[0];};
  async function act(s,action,method='v2.commit'){const plan=await call('v2.plan',{frameId:0,stateVersion:s.stateVersion,action});return call(method,{actionId:plan.actionId,stateVersion:plan.stateVersion});}
  await call('pin',{tabId});let observed=await state();
  const consent=find(observed,'Consent');assert.equal(consent.kind,'checkbox');assert.equal(consent.interactionSurface,'label');assert.equal(consent.checked,false);
  for(const name of ['Display hidden','AX hidden','Unassociated','Ambiguous','Inert'])assert(!observed.snapshot.targets.some(t=>t.name===name),name+' exposed');
  assert(find(observed,'Disabled').disabled);assert(find(observed,'Password').secret);
  const dom=await act(observed,{type:'fill',targetId:find(observed,'Name').id,value:'Controlled',backend:'dom'},'step');assert.equal(dom.action.outcome,'verified');assert.equal(await page.locator('#model').textContent(),'Controlled|false');assert.equal(await page.getByRole('button',{name:'Submit',exact:true}).isEnabled(),false);
  observed=await state();await act(observed,{type:'check',targetId:find(observed,'Consent').id,checked:true});assert.equal(await page.locator('#model').textContent(),'Controlled|true');assert.equal(await page.getByRole('button',{name:'Submit',exact:true}).isEnabled(),true);assert.equal(await page.evaluate(()=>window.linkClicks),0);
  checks.push('real controlled React input and clipped consent state; no link activation');
  observed=await state();await act(observed,{type:'click',targetId:find(observed,'Consent').id,backend:'native'});assert.equal(await page.getByRole('checkbox',{name:'Consent',exact:true}).isChecked(),false);
  observed=await state();await act(observed,{type:'check',targetId:find(observed,'Radio').id,checked:true});assert(await page.getByRole('radio',{name:'Radio',exact:true}).isChecked());assert.equal(await page.getByRole('radio',{name:'Other radio',exact:true}).isChecked(),false);
  checks.push('native label click and native radio identity');
  for(const action of [{type:'check',checked:true},{type:'click',backend:'native'},{type:'key',key:'Space'}]){observed=await state();const plan=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,action:{...action,targetId:find(observed,'Read-only').id}});await call('v2.commit',{actionId:plan.actionId,stateVersion:plan.stateVersion},'field_readonly');}assert.equal(await page.getByRole('checkbox',{name:'Read-only',exact:true}).isChecked(),false);
  observed=await state();await act(observed,{type:'check',targetId:find(observed,'Transparent').id,checked:true});assert(await page.getByRole('checkbox',{name:'Transparent',exact:true}).isChecked());
  await worker.evaluate(({origin,tabId})=>{globalThis.createFixture('readonly',origin,true);return globalThis.fixtureCall('readonly','pin',{tabId});},{origin,tabId});const readonlyResult=await worker.evaluate(()=>globalThis.fixtureCall('readonly','v2.plan',{frameId:0,stateVersion:'unused',action:{type:'check',targetId:'r0',checked:true}}));assert.equal(readonlyResult.code,'readonly_mode');
  checks.push('read-only controls and read-only profiles refuse label writes before dispatch');
  observed=await state();const disabled=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,action:{type:'check',targetId:find(observed,'Disabled').id,checked:true}});await call('v2.commit',{actionId:disabled.actionId,stateVersion:disabled.stateVersion},'target_not_ready');assert.equal(await page.getByRole('checkbox',{name:'Disabled',exact:true}).isChecked(),false);
  observed=await state();await act(observed,{type:'replace',targetId:find(observed,'Name').id,start:0,end:10,text:'Updated'});assert.equal(await page.locator('#model').textContent(),'Updated|false');
  observed=await state();await act(observed,{type:'replace',targetId:find(observed,'Notes').id,start:1,end:3,text:'XY'});assert.equal(await page.getByRole('textbox',{name:'Notes',exact:true}).inputValue(),'aXYdef');
  observed=await state();const password=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,action:{type:'replace',targetId:find(observed,'Password').id,start:0,end:1,text:'x'}},'sensitive_or_unsupported_field');
  checks.push('range replacement updates framework state and preserves protected controls');
  observed=await state();await page.locator('#cover').evaluate(el=>{el.style.display='block';});const blocked=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,action:{type:'check',targetId:find(observed,'Consent').id,checked:true}});const obscured=await call('v2.commit',{actionId:blocked.actionId,stateVersion:blocked.stateVersion},'target_obscured');assert.equal(obscured.details.dispatch,'not_sent');assert.equal(await page.getByRole('checkbox',{name:'Consent',exact:true}).isChecked(),false);await page.locator('#cover').evaluate(el=>{el.style.display='none';});
  observed=await state();const interrupted=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,action:{type:'fill',targetId:find(observed,'Name').id,value:'Do not replay',backend:'dom'}});await page.getByRole('textbox',{name:'Name',exact:true}).fill('User edit');const staleInput=await call('v2.commit',{actionId:interrupted.actionId,stateVersion:interrupted.stateVersion},'stale_snapshot');assert.equal(staleInput.details.nextStep,'observe');assert.equal(await page.locator('#model').textContent(),'User edit|false');
  checks.push('overlay blocks label actions and trusted user edits invalidate snapshots without replay');
  const motion=await page.addStyleTag({content:'@keyframes diagnostic-motion {from {transform:translateX(0)} to {transform:translateX(200px)}} input[aria-label="Name"]{animation:diagnostic-motion .8s linear infinite}'});
  observed=await state();const moving=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,action:{type:'fill',targetId:find(observed,'Name').id,value:'Never insert',backend:'native'}});const movement=await call('v2.commit',{actionId:moving.actionId,stateVersion:moving.stateVersion},'target_moved');assert.equal(movement.details.dispatch,'not_sent');assert.equal(movement.details.geometryStage,'settle');assert(movement.details.geometry);assert(movement.details.previousGeometry);assert.equal(await page.locator('#model').textContent(),'User edit|false');await motion.evaluate(el=>el.remove());
  checks.push('continuous geometry movement reports rectangles and prevents native dispatch');
  observed=await state();const moved=find(observed,'Rebound');await page.locator('#replace-label').evaluate(label=>{const form=document.createElement('form');label.after(form);form.append(label);});const movedPlan=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,action:{type:'check',targetId:moved.id,checked:true}});await call('v2.commit',{actionId:movedPlan.actionId,stateVersion:movedPlan.stateVersion},'stale_reference');
  observed=await state();const rebound=find(observed,'Rebound');await page.locator('#replace-label').evaluate(label=>{label.replaceWith(label.cloneNode(true));});const stale=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,action:{type:'check',targetId:rebound.id,checked:true}});await call('v2.commit',{actionId:stale.actionId,stateVersion:stale.stateVersion},'stale_reference');
  checks.push('replaced label/control cannot inherit an old write identity');
  const other=await context.newPage();await other.goto(origin+'/other');
  observed=await state();assert.equal(observed.interaction.tab.active,false);const native=await act(observed,{type:'fill',targetId:find(observed,'Name').id,value:'Background',backend:'native'},'step');assert.equal(native.action.outcome,'verified');assert.equal(await page.locator('#model').textContent(),'Background|false');
  checks.push('native fill in an inactive tab with a typed V2 plan through step');
  await call('pin',{tabId});await call('v2.read',{frameId:0,targetId:'r0',format:'text',offset:0,limit:100},'observe_first');
  const readable=await state(),dialogId=readable.snapshot.targets.find(t=>t.kind==='dialog').id;
  const menu=await call('observe',{recipe:'fill'});assert(menu.stateVersion);const field=menu.snapshot.targets.find(t=>t.kind==='field'&&t.name==='Name');assert(field);
  const capture=await call('v2.capture',{stateVersion:menu.stateVersion,targetId:dialogId,redactTargets:[]});assert(capture.captureId);await call('v2.capture_release');
  const prepared=await call('manual',{recipe:'fill',targetId:field.id,fields:{Name:'Legacy'}});assert.equal(prepared.stateVersion,menu.stateVersion);await call('step',{actionId:prepared.actionId,stateVersion:prepared.stateVersion,expect:'none',timeoutMs:1000});assert.equal(await page.locator('#model').textContent(),'Legacy|false');
  checks.push('reattach requires observation; legacy standalone fill and returned stateVersion');
  await page.evaluate(()=>{document.querySelector('dialog').remove();document.body.replaceChildren();for(let i=0;i<140;i++){const b=document.createElement('button');b.textContent='Action '+i;document.body.append(b);}});
  const first=await call('observe',{recipe:'click'}),second=await call('observe',{recipe:'click',cursor:first.nextCursor}),third=await call('observe',{recipe:'click',cursor:second.nextCursor});assert.equal(first.snapshot.targets.length,48);assert.equal(second.snapshot.targets[0].name,'Action 48');assert.equal(third.snapshot.targets.at(-1).name,'Action 139');assert.equal(third.nextCursor,null);
  const p=await call('manual',{recipe:'click',targetId:third.snapshot.targets.at(-1).id});await call('step',{actionId:p.actionId,stateVersion:p.stateVersion,expect:'none',timeoutMs:1000});
  checks.push('all 140 menu targets are reachable and the final one can execute');
  await page.setContent(`<table aria-label="Outer"><tr><td rowspan="2">Group</td><td><table aria-label="Inner"><tr><td aria-colindex="1">Nested</td></tr></table></td></tr><tr><td>Last</td></tr></table>
    <div role="grid" aria-label="Malformed"><div role="row"><div role="gridcell" aria-rowspan="2" aria-colindex="1">A</div></div><div role="row"><div role="gridcell" aria-colindex="1">B</div></div></div>
    <textarea aria-label="Reply"></textarea><button onclick="window.saved=(window.saved??0)+1">Save reply</button>`);
  observed=await state();
  const readTable=async(name)=>call('v2.read',{frameId:0,targetId:find(observed,name).id,format:'rows',offset:0,limit:100});
  const outer=await readTable('Outer'),inner=await readTable('Inner');
  assert.deepEqual(outer.rows,[['Group','Nested'],['Group','Last']]);assert.equal(outer.complete,true);
  assert.deepEqual(inner.rows,[['Nested']]);assert.equal(inner.complete,true);
  await call('v2.read',{frameId:0,targetId:find(observed,'Malformed').id,format:'rows',offset:0,limit:100},'overlapping_table_cells');
  checks.push('nested tables have independent exact rows; actual conflicting spans still fail');
  observed=await state();let preparedReply=await call('manual',{recipe:'fill',targetId:find(observed,'Reply').id,fields:{Reply:'Checked'}});
  const filledReply=await call('step',{actionId:preparedReply.actionId,stateVersion:preparedReply.stateVersion,expect:'none',timeoutMs:1000});
  assert.equal(await page.getByRole('textbox',{name:'Reply',exact:true}).inputValue(),'Checked');
  assert.equal(filledReply.snapshot.targets.find(t=>t.name==='Malformed').previewError,'overlapping_table_cells');
  observed=await state();await call('manual',{recipe:'click',targetId:find(observed,'Reply').id},'wrong_target_kind');
  observed=await state();preparedReply=await call('manual',{recipe:'click',targetId:find(observed,'Save reply').id});
  await call('v2.commit',{actionId:preparedReply.actionId,stateVersion:preparedReply.stateVersion},'legacy_action_requires_step_or_execute');
  await call('step',{actionId:preparedReply.actionId,stateVersion:preparedReply.stateVersion,expect:'none',timeoutMs:1000});assert.equal(await page.evaluate(()=>window.saved),1);
  observed=await state();const v2Plan=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,action:{type:'click',targetId:find(observed,'Save reply').id}});
  await call('execute',{actionId:v2Plan.actionId},'v2_plan_requires_commit_or_step');assert.equal(await page.evaluate(()=>window.saved),1);
  await call('step',{actionId:v2Plan.actionId,stateVersion:v2Plan.stateVersion});assert.equal(await page.evaluate(()=>window.saved),2);
  await call('step',{actionId:v2Plan.actionId,stateVersion:v2Plan.stateVersion},'stale_snapshot');assert.equal(await page.evaluate(()=>window.saved),2);
  observed=await state();await call('manual',{recipe:'click',targetId:find(observed,'Save reply').id});
  await call('execute');assert.equal(await page.evaluate(()=>window.saved),3);
  checks.push('legacy prepare/step survives malformed previews; V2 step dispatches once and executor mismatches do not dispatch');
  checks.push('panel-compatible execute without an explicit actionId consumes its legacy action once');

  await page.goto(origin+'/terminal');
  await other.setContent('<title>Foreground witness</title><textarea aria-label="Witness">untouched</textarea>');
  await other.bringToFront();await other.getByRole('textbox').focus();
  const witnessId=await worker.evaluate(async()=> (await chrome.tabs.query({active:true,currentWindow:true}))[0].id);
  await worker.evaluate(()=>{globalThis.terminalActivations=[];chrome.tabs.onActivated.addListener(info=>globalThis.terminalActivations.push(info.tabId));});
  assert.notEqual(witnessId,tabId);
  await call('pin',{tabId});
  const terminal=s=>find(s,'Fixture terminal'),data=()=>page.evaluate(()=>globalThis.terminalData);
  observed=await state();
  assert.equal(observed.interaction.tab.active,false);
  assert.equal(terminal(observed).kind,'textbox');
  assert.equal(terminal(observed).interactionSurface,'terminal');
  assert.equal(terminal(observed).value,undefined);
  assert.equal(find(observed,'Read-only terminal').readonly,true);
  assert.equal(observed.snapshot.targets.filter(node=>node.interactionSurface==='terminal').length,2);
  assert(!observed.snapshot.targets.some(node=>['Private terminal input','Unrelated hidden field'].includes(node.name)));
  for(const [action,expected] of [
    [{type:'fill',backend:'dom',value:'blocked'},'unsupported_terminal_action'],
    [{type:'replace',backend:'native',start:0,end:0,text:'blocked'},'unsupported_terminal_action'],
    [{type:'fill',backend:'native',value:'blocked\n'},'terminal_control_characters'],
    [{type:'fill',backend:'native',value:'blocked\x1b'},'terminal_control_characters'],
  ])await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,action:{...action,targetId:terminal(observed).id}},expected);

  const readonlyTerminalPlan=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,
    action:{type:'fill',backend:'native',targetId:find(observed,'Read-only terminal').id,value:'blocked'}});
  await call('v2.commit',{actionId:readonlyTerminalPlan.actionId,stateVersion:readonlyTerminalPlan.stateVersion},'field_readonly');

  await page.locator('#shell .xterm').evaluate(wrapper=>{
    const cover=document.createElement('div');cover.id='terminal-cover';
    cover.style.cssText='position:absolute;inset:0;z-index:100;background:#eee';
    wrapper.append(cover);
  });
  observed=await state();
  const coveredTerminalPlan=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,
    action:{type:'fill',backend:'native',targetId:terminal(observed).id,value:'blocked'}});
  const coveredTerminal=await call('v2.commit',{actionId:coveredTerminalPlan.actionId,stateVersion:coveredTerminalPlan.stateVersion},'target_obscured');
  assert.equal(coveredTerminal.details.dispatch,'not_sent');
  assert.equal(await page.locator('#shell textarea').evaluate(helper=>helper===document.activeElement),false);
  await page.locator('#terminal-cover').evaluate(node=>node.remove());

  await page.evaluate(()=>globalThis.setTerminalScreenReaderMode(true));
  await page.locator('#shell .xterm-accessibility').waitFor({state:'attached'});
  for(const action of [{type:'fill',backend:'native',value:'blocked'},{type:'key',key:'Enter'}]){
    observed=await state();
    const accessibleTerminalPlan=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,
      action:{...action,targetId:terminal(observed).id}});
    await call('v2.commit',{actionId:accessibleTerminalPlan.actionId,stateVersion:accessibleTerminalPlan.stateVersion},'unsupported_terminal_mode');
  }
  assert.deepEqual(await data(),[]);
  await page.evaluate(()=>globalThis.setTerminalScreenReaderMode(false));
  await page.locator('#shell .xterm-accessibility').waitFor({state:'detached'});

  observed=await state();
  const staleTerminalPlan=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,
    action:{type:'fill',backend:'native',targetId:terminal(observed).id,value:'blocked'}});
  await page.locator('#shell textarea').evaluate(helper=>{
    globalThis.originalTerminalHelper=helper;
    helper.replaceWith(helper.cloneNode(true));
  });
  await call('v2.commit',{actionId:staleTerminalPlan.actionId,stateVersion:staleTerminalPlan.stateVersion},'stale_reference');
  await page.locator('#shell textarea').evaluate(helper=>{helper.replaceWith(globalThis.originalTerminalHelper);});
  assert.deepEqual(await data(),[]);

  const terminalText='background terminal text';
  observed=await state();
  const typed=await act(observed,{type:'fill',backend:'native',targetId:terminal(observed).id,value:terminalText});
  assert.equal(typed.action.backend,'chrome_input');
  assert.equal(typed.action.dispatch,'sent');
  assert.equal(typed.action.outcome,'unverified');
  assert.deepEqual(await data(),[terminalText]);
  observed=await state();
  const enterPlan=await call('v2.plan',{frameId:0,stateVersion:observed.stateVersion,
    action:{type:'key',targetId:terminal(observed).id,key:'Enter'},
    expect:{type:'text',targetId:find(observed,'Terminal result').id,contains:'Explicit Enter received'}});
  const entered=await call('v2.commit',{actionId:enterPlan.actionId,stateVersion:enterPlan.stateVersion});
  assert.equal(entered.readiness.state,'verified');
  assert.deepEqual(await data(),[terminalText,'\r']);
  assert.deepEqual(await worker.evaluate(async()=>({
    active:(await chrome.tabs.query({active:true,currentWindow:true}))[0].id,activations:globalThis.terminalActivations,
  })),{active:witnessId,activations:[]});
  assert.equal(await other.getByRole('textbox').inputValue(),'untouched');
  checks.push('xterm native text and explicit Enter work in an inactive tab without changing foreground input');
  checks.push('terminal rejects private, read-only and replaced helpers, an obscured renderer, screen reader mode, DOM input, and pasted control characters');
  console.log(JSON.stringify({passed:true,checks,fixture:directory}));
}finally{clearTimeout(watchdog);await context?.close();await new Promise(resolve=>server.close(resolve));}
