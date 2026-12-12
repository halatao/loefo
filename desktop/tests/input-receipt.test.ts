import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {DesktopError, type Access} from '../src/consent.js';
import {DriverBeforeSendError, type Driver, type Packet} from '../src/driver.js';
import {DesktopSession} from '../src/session.js';

function editor() {
  const epoch=randomUUID();
  const lease=process.platform==='win32'?'\\\\.\\pipe\\loefo-receipt-'+epoch:'\0loefo-receipt-'+epoch;
  const state={
    access:'allowed' as Access, title:'Draft', focused:true, text:'', writes:0,
    onWrite:(_name:string,_args:Record<string,unknown>)=>{},
    onRead:()=>{},
  };
  const window=()=>({backend:'x11',window_id:12,pid:91,app_id:'editor',title:state.title,focused:state.focused,bounds:{x:0,y:0,width:900,height:600}});
  const driver:Driver={close(){},async call(name,args):Promise<Packet>{
    if(name==='list_windows')return {data:{backend:'x11',windows:[window()]}};
    if(name==='get_app_state'){
      state.onRead();
      return {data:{window_context:window(),tree_scoped:true,snapshot_id:'editor-snapshot',accessibility_tree:[
        {index:5,role:'text',name:'Document',states:['editable'],text:{content:state.text}},
        {index:8,role:'push button',name:'Save as',actions:['click']},
      ]}};
    }
    assert.ok(['press_key','type_text','perform_action','set_value'].includes(name));
    state.writes++;
    state.onWrite(name,args);
    return {data:{ok:true,verified:name==='set_value'?true:undefined}};
  }};
  const consent={lease,read:async()=>({access:state.access,epoch}),set:async(access:Access)=>{
    state.access=access;return {access,epoch};
  }};
  const session=new DesktopSession(consent,()=>driver,{check:async()=>{}});
  const observe=async()=>String((await session.observe({windowId:12})).body.observationId);
  return {state,session,observe};
}

for(const count of [2,5]){
  test('all '+count+' inputs acknowledged before Save As moved focus',async()=>{
    const {state,session,observe}=editor();
    try {
      const observationId=await observe();
      state.onWrite=()=>{if(state.writes===count)state.focused=false;};
      const steps=Array.from({length:count},(_,i)=>({key:i===count-1?'Ctrl+Shift+s':'End'}));
      const {body}=await session.sequence(12,observationId,steps);
      assert.equal(body.completedSteps,count);
      assert.equal(body.outcome,'dispatched');
      assert.equal(body.postObservation,'unavailable');
      assert.equal(body.reason,'window_changed');
      assert.equal(body.uncertainStep,undefined);
      assert.equal(body.observationId,undefined);
      assert.match(String(body.nextStep),/desktop_observe/);
      await assert.rejects(session.sequence(12,observationId,steps),/observation_expired/);
      assert.equal(state.writes,count);
    } finally {session.stop();}
  });
}

test('one indexed multiline replacement yields fresh evidence despite the modified document title',async()=>{
  const {state,session,observe}=editor();
  try {
    const observationId=await observe();
    const text='Cena 7 500 Kč\nPříliš žluťoučký kůň\n';
    state.onWrite=(name,args)=>{
      assert.equal(name,'set_value');
      state.text=String(args.value);state.title='*Draft';
    };
    const {body}=await session.act({kind:'type',windowId:12,observationId,elementIndex:5,text});
    assert.equal(body.completedSteps,1);
    assert.equal(body.postObservation,'observed');
    assert.equal(body.outcome,'verified');
    assert.equal((body.window as {title:string}).title,'*Draft');
    assert.equal((body.elements as {text:string}[])[0].text,text);
    assert.notEqual(body.observationId,observationId);
    assert.equal(state.writes,1);
  }finally{session.stop();}
});

test('failed refresh after an acknowledged click consumes the observation and preserves dispatch',async()=>{
  const {state,session,observe}=editor();
  try {
    const observationId=await observe();
    state.onRead=()=>{throw new DesktopError('driver_disconnected');};
    const {body}=await session.act({kind:'click',windowId:12,observationId,elementIndex:8});
    assert.equal(body.outcome,'dispatched');assert.equal(body.completedSteps,1);
    assert.equal(body.postObservation,'unavailable');assert.equal(body.reason,'driver_disconnected');
    assert.equal(body.uncertainStep,undefined);assert.equal(body.observationId,undefined);
    await assert.rejects(session.act({kind:'click',windowId:12,observationId,elementIndex:8}),/observation_expired/);
    assert.equal(state.writes,1);
  }finally{session.stop();}
});

test('loss of the second input acknowledgement identifies exactly the uncertain step',async()=>{
  const {state,session,observe}=editor();
  try {
    const observationId=await observe();
    state.onWrite=()=>{if(state.writes===2)throw new DesktopError('driver_disconnected');};
    await assert.rejects(session.sequence(12,observationId,[{key:'End'},{text:'Text'},{key:'Return'}]),error=>{
      assert.ok(error instanceof DesktopError);assert.equal(error.code,'action_outcome_unknown');
      assert.deepEqual(error.details,{completedSteps:1,uncertainStep:2,postObservation:'not_attempted'});return true;
    });
    assert.equal(state.writes,2);
  }finally{session.stop();}
});

test('a known pre-send transport failure has no uncertain step',async()=>{
  const {state,session,observe}=editor();
  try {
    const observationId=await observe();
    state.onWrite=()=>{throw new DriverBeforeSendError('driver_disconnected');};
    await assert.rejects(session.act({kind:'key',key:'Return',windowId:12,observationId}),error=>{
      assert.ok(error instanceof DesktopError);assert.equal(error.code,'driver_disconnected');
      assert.deepEqual(error.details,{completedSteps:0,postObservation:'not_attempted'});return true;
    });
  }finally{session.stop();}
});

test('revocation after acknowledgement returns just the count and permission error',async()=>{
  const {state,session,observe}=editor();
  try {
    const observationId=await observe();
    state.onWrite=()=>{state.access='revoked';};
    await assert.rejects(session.sequence(12,observationId,[{key:'End'},{text:'sensitive'}]),error=>{
      assert.ok(error instanceof DesktopError);assert.equal(error.code,'desktop_revoked');
      assert.deepEqual(error.details,{completedSteps:1,postObservation:'not_attempted'});return true;
    });
    assert.equal(state.writes,1);
  }finally{session.stop();}
});

test('revocation while waiting for a lost input acknowledgement preserves the permission error',async()=>{
  const {state,session,observe}=editor();
  try {
    const observationId=await observe();
    state.onWrite=()=>{state.access='revoked';throw new DesktopError('driver_disconnected');};
    await assert.rejects(session.act({kind:'key',key:'Return',windowId:12,observationId}),error=>{
      assert.ok(error instanceof DesktopError);assert.equal(error.code,'desktop_revoked');
      assert.deepEqual(error.details,{completedSteps:0,uncertainStep:1,postObservation:'not_attempted'});return true;
    });
  }finally{session.stop();}
});
