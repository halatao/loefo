import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {PNG} from 'pngjs';
import {DesktopSession} from '../src/session.js';
import {windowImage,windowPoint} from '../src/image.js';
import {DesktopError,x11Available,type Access} from '../src/consent.js';
import type {Driver,Packet} from '../src/driver.js';

function fixture(nodes:Record<string,unknown>[]=[{index:4,role:'text',name:'Editor',states:['editable'],text:{content:'hi'}}]) {
  let access:Access='allowed', epoch=randomUUID(), closed=false, uncertain=false, locked=false;
  const lease=process.platform==='win32'?'\\\\.\\pipe\\loefo-test-'+randomUUID():'\0loefo-test-'+randomUUID();
  const consent={lease,read:async()=>({access,epoch}),set:async(next:Access)=>{access=next;epoch=randomUUID();return {access,epoch};}};
  const window={backend:'x11',window_id:10,title:'Editor',pid:20,app_id:'editor',focused:true,bounds:{x:50,y:80,width:720,height:480}};
  const calls:{name:string;args:Record<string,unknown>}[]=[];
  let intercept: ((name:string)=>Promise<void>)|undefined;
  const driver:Driver={close(){closed=true;},async call(name,args):Promise<Packet>{
    calls.push({name,args});
    await intercept?.(name);
    if(name==='list_windows')return {data:{backend:'x11',windows:[window]}};
    if(name==='get_app_state')return {data:{window_context:window,tree_scoped:true,snapshot_id:'upstream-1',accessibility_tree:nodes}};
    if(name==='type_text'||name==='press_key'||name==='click')return {data:{ok:true}};
    if(name==='screenshot')return {data:{cropped_to_window:true,window_title:window.title,width:720,height:480,coordinate_width:720,coordinate_height:480},image:{type:'image',mimeType:'image/jpeg',data:'ZmFrZQ=='}};
    if(name==='set_value')return {data:{ok:true,verified:!uncertain}};
    throw Error(name);
  }};
  const lock={check:async()=>{if(locked)throw new DesktopError('screen_locked');}};
  return {consent,session:new DesktopSession(consent,()=>driver,lock),window,calls,lock,markLocked:()=>{locked=true;},get closed(){return closed;},get driver(){return driver;},
    uncertain:()=>{uncertain=true;},intercept:(fn:(name:string)=>Promise<void>)=>{intercept=fn;}};
}

test('a compact observation preserves AT-SPI parent zero and distinguishes showing from preloaded documents',async()=>{
  const f=fixture([
    {index:0,role:'application'},
    {index:1,parent_index:0,role:'frame',states:['showing']},
    {index:6,parent_index:1,role:'tool bar',states:['showing']},
    {index:7,parent_index:6,role:'combo box',states:['showing','editable']},
    {index:8,parent_index:1,role:'document web',states:['visible','showing']},
    {index:9,parent_index:1,role:'document web',states:['visible']},
    {index:10,parent_index:8,role:'paragraph',states:['showing']},
  ]);
  try{
    const {body}=await f.session.observe({windowId:10});
    const elements=body.elements as {parentIndex?:number; states?:string[]}[];
    assert.deepEqual(elements.map(e=>e.parentIndex),[undefined,0,1,6,1,1,8]);
    assert.deepEqual(elements.map(e=>e.states?.includes('showing')??false),[false,true,true,true,true,false,true]);
  }finally{f.session.stop();}
});

test('the same observation cannot mutate twice and a changed window receives no input',async()=>{
  const f=fixture();
  try{
    const initial=await f.session.observe({windowId:10});
    const action={kind:'type' as const,windowId:10,observationId:String(initial.body.observationId),text:'Příliš',elementIndex:4};
    const updated=await f.session.act(action);
    assert.equal(updated.body.outcome,'verified');
    const write=f.calls.find(c=>c.name==='set_value')!;
    assert.deepEqual(write.args,{window_id:10,element_index:4,snapshot_id:'upstream-1',value:'Příliš'});
    await assert.rejects(f.session.act(action),/observation_expired/);
    f.window.title='Another document';
    await assert.rejects(f.session.act({...action,observationId:String(updated.body.observationId)}),/window_changed/);
    assert.equal(f.calls.filter(c=>c.name==='set_value').length,1);
  }finally{f.session.stop();}
});

test('an uncertain action consumes its token and is never retried',async()=>{
  const f=fixture();
  try{
    const previous=await f.session.observe({windowId:10});
    f.uncertain();
    const action={kind:'type' as const,windowId:10,observationId:String(previous.body.observationId),text:'example',elementIndex:4};
    await assert.rejects(f.session.act(action),/action_outcome_unknown/);
    await assert.rejects(f.session.act(action),/observation_expired/);
    assert.equal(f.calls.filter(c=>c.name==='set_value').length,1);
  }finally{f.session.stop();}
});

test('a concurrent handoff suppresses an in-flight response and releases the active controller',async()=>{
  const f=fixture();
  const other=new DesktopSession(f.consent,()=>f.driver,f.lock);
  let start!:()=>void, complete!:()=>void;
  const started=new Promise<void>(resolve=>{start=resolve;});
  const finish=new Promise<void>(resolve=>{complete=resolve;});
  try{
    await f.session.windows();
    await assert.rejects(other.windows(),/desktop_in_use/);
    f.intercept(async name=>{if(name==='get_app_state'){start();await finish;}});
    const read=f.session.observe({windowId:10});
    await started;await f.session.handoff();complete();
    await assert.rejects(read,/desktop_paused/);assert(f.closed);
    await assert.rejects(other.windows(),/desktop_paused/);
    await f.consent.set('allowed');
    assert.equal((await other.windows()).windows[0].id,10);
  }finally{complete();f.session.stop();other.stop();}
});

test('crop clicks map independent axes to the original window and reject clipped windows',()=>{
  const src=new PNG({width:8,height:6});src.data.fill(255);
  const packet={data:{width:8,height:6,coordinate_width:16,coordinate_height:18,cropped_to_window:true},image:{type:'image' as const,mimeType:'image/png',data:PNG.sync.write(src).toString('base64')}};
  const crop={x:2,y:1,width:3,height:2};
  const {image,view}=windowImage(packet,crop);
  assert.equal(PNG.sync.read(Buffer.from(image.data,'base64')).width,3);
  const bounds={x:80,y:40,width:16,height:18};
  assert.deepEqual(windowPoint(view,bounds,1,1),{x:7,y:7});
  assert.throws(()=>windowPoint(view,bounds,3,1),/outside_image/);
  assert.throws(()=>windowPoint(view,{...bounds,width:15},1,1),/partially_visible/);
  assert.throws(()=>windowImage({...packet,data:{...packet.data,cropped_to_window:false}}),/invalid_target_image/);
});

test('plain X11, XWayland and unavailable sessions report distinct support',()=>{
  assert.equal(x11Available({DISPLAY:':0',XDG_SESSION_TYPE:'x11'},'linux'),undefined);
  assert.equal(x11Available({DISPLAY:':0',WAYLAND_DISPLAY:'wayland-0'},'linux'),'wayland_not_supported');
  assert.equal(x11Available({},'linux'),'x11_display_missing');
});

test('coordinate actions return a current screenshot and skip accessibility traversal',async()=>{
  const f=fixture();
  try{
    const before=await f.session.screenshot({windowId:10});
    const result=await f.session.act({windowId:10,observationId:String(before.body.observationId),kind:'click',x:12,y:14});
    assert.equal(result.image?.type,'image');
    assert.notEqual(result.body.observationId,before.body.observationId);
    assert.deepEqual(f.calls.filter(c=>c.name==='click')[0].args,{window_id:10,x:12,y:14,relative:true,delivery:'focus'});
    assert.equal(f.calls.filter(c=>c.name==='get_app_state').length,0);
    assert.equal(f.calls.filter(c=>c.name==='screenshot').length,2);
  }finally{f.session.stop();}
});

test('literal keyboard text is validated before consuming an observation; known inputs need only one final observation',async()=>{
  const f=fixture();
  try{
    const before=await f.session.observe({windowId:10}), id=String(before.body.observationId);
    await assert.rejects(async()=>f.session.act({windowId:10,observationId:id,kind:'type',text:'B3\n'}),/separate_key/);
    const result=await f.session.sequence(10,id,[{text:'B3'},{key:'Return'}]);
    assert.equal(result.body.completedSteps,2);
    assert.equal(f.calls.filter(c=>c.name==='get_app_state').length,2);
    assert.deepEqual(f.calls.filter(c=>c.name==='type_text'||c.name==='press_key').map(c=>c.name),['type_text','press_key']);
    await assert.rejects(f.session.sequence(10,id,[{key:'Return'}]),/observation_expired/);
  }finally{f.session.stop();}
});

test('known inputs stop before sending anything into a newly focused window',async()=>{
  const f=fixture();
  try{
    const before=await f.session.observe({windowId:10});
    f.intercept(async name=>{if(name==='press_key')f.window.focused=false;});
    const result=await f.session.sequence(10,String(before.body.observationId),[{key:'Return'},{text:'Next'}]);
    assert.deepEqual([result.body.outcome,result.body.completedSteps,result.body.reason],['stopped',1,'window_changed']);
    assert(!f.calls.some(c=>c.name==='type_text'));
  }finally{f.session.stop();}
});

test('a screen lock pauses the grant and suppresses further reads and input',async()=>{
  const f=fixture();
  try{
    const before=await f.session.observe({windowId:10});
    f.intercept(async name=>{if(name==='press_key')f.markLocked();});
    await assert.rejects(f.session.sequence(10,String(before.body.observationId),[{key:'Return'},{text:'Next'}]),/screen_locked/);
    assert.equal((await f.session.status()).access,'paused');
    assert(f.closed);assert(!f.calls.some(c=>c.name==='type_text'));
    await assert.rejects(f.session.windows(),/desktop_paused/);
  }finally{f.session.stop();}
});

test('implicit observation binds only the focused window for subsequent explicit input',async()=>{
  const f=fixture();
  try{
    const before=await f.session.observe({});
    assert.equal((before.body.window as {id:number}).id,10);
    await assert.rejects(f.session.act({kind:'key',windowId:11,observationId:String(before.body.observationId),key:'Return'}),/observation_expired/);
    const shot=await f.session.screenshot({});
    assert(shot.image);
    assert.deepEqual(f.calls.filter(c=>c.name==='screenshot').map(c=>c.args.window_id),[10]);
    f.window.focused=false;
    await assert.rejects(f.session.screenshot({focus:true}),/focused_window_unavailable/);
    await assert.rejects(f.session.observe({focus:true}),/focused_window_unavailable/);
    assert(!f.calls.some(c=>c.name==='activate_window'));
  }finally{f.session.stop();}
});

test('implicit observation withholds the result if focus moves during the read',async()=>{
  const f=fixture();
  try{
    f.intercept(async name=>{if(name==='get_app_state')f.window.focused=false;});
    await assert.rejects(f.session.observe({}),/focused_window_unavailable|window_changed/);
    assert(!f.calls.some(c=>c.name==='activate_window'));
  }finally{f.session.stop();}
});
