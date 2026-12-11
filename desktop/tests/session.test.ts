import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {PNG} from 'pngjs';
import {DesktopSession} from '../src/session.js';
import {windowImage,windowPoint} from '../src/image.js';
import {x11Available,type Access} from '../src/consent.js';
import type {Driver,Packet} from '../src/driver.js';

function fixture() {
  let access:Access='allowed', epoch=randomUUID(), closed=false, uncertain=false;
  const lease=process.platform==='win32'?'\\\\.\\pipe\\loefo-test-'+randomUUID():'\0loefo-test-'+randomUUID();
  const consent={lease,read:async()=>({access,epoch}),set:async(next:Access)=>{access=next;epoch=randomUUID();return {access,epoch};}};
  const window={backend:'x11',window_id:10,title:'Editor',pid:20,app_id:'editor',focused:true,bounds:{x:50,y:80,width:720,height:480}};
  const calls:{name:string;args:Record<string,unknown>}[]=[];
  let intercept: ((name:string)=>Promise<void>)|undefined;
  const driver:Driver={close(){closed=true;},async call(name,args):Promise<Packet>{
    calls.push({name,args});
    await intercept?.(name);
    if(name==='list_windows')return {data:{backend:'x11',windows:[window]}};
    if(name==='get_app_state')return {data:{window_context:window,tree_scoped:true,snapshot_id:'upstream-1',accessibility_tree:[{index:4,role:'text',name:'Editor',states:['editable'],text:{content:'hi'}}]}};
    if(name==='set_value')return {data:{ok:true,verified:!uncertain}};
    throw Error(name);
  }};
  return {consent,session:new DesktopSession(consent,()=>driver),window,calls,get closed(){return closed;},get driver(){return driver;},
    uncertain:()=>{uncertain=true;},intercept:(fn:(name:string)=>Promise<void>)=>{intercept=fn;}};
}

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
  const other=new DesktopSession(f.consent,()=>f.driver);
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
