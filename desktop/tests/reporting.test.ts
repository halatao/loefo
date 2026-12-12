import assert from 'node:assert/strict';
import test from 'node:test';
import {DesktopReportSignals} from '../src/reporting.js';

function harness() {
  const findings:string[] = [];
  const signals = new DesktopReportSignals(rule=>findings.push(rule));
  const after = (tool:string, args:object, result:object, error?:string) =>
    signals.finish(signals.begin(tool,args),result,error);
  return {findings, signals, after};
}

const view = {window:{id:5,pid:7,focused:true,title:'PRIVATE'}, accessibility:'available', truncated:false};
const input = {...view,outcome:'dispatched',completedSteps:1,postObservation:'observed'};

test('a same-window unfiltered read following a complete observed input produces only a fixed finding',()=>{
  const {after,findings} = harness();
  after('desktop_type',{text:'PRIVATE-INPUT'},input);
  after('desktop_observe',{}, {...view,elements:[{text:'PRIVATE-PAGE'}]});
  after('desktop_observe',{},view);
  assert.deepEqual(findings,['desktop.observe.after-input']);
});

test('a targeted, focused, changed, incomplete or freshly needed observation is not marked as extra',()=>{
  const {after,findings} = harness();
  for(const args of [{query:'PRIVATE'},{focus:true}]) {
    after('desktop_click',{},input); after('desktop_observe',args,view);
  }
  for(const changed of [{window:{...view.window,id:6}},{window:{...view.window,pid:12}},{truncated:true}]) {
    after('desktop_click',{},input); after('desktop_observe',{}, {...view,...changed});
  }
  for(const changed of [{postObservation:'unavailable'},{accessibility:'unavailable'},{truncated:true},
    {outcome:'stopped'},{completedSteps:0},{uncertainStep:1},{window:{...view.window,focused:false}}]) {
    after('desktop_click',{}, {...input,...changed}); after('desktop_observe',{},view);
  }
  after('desktop_sequence',{steps:[{},{}]},input); after('desktop_observe',{},view);
  after('desktop_click',{},input); after('desktop_windows',{},{}); after('desktop_observe',{},view);
  assert.deepEqual(findings,[]);
});

test('overlapping calls and a changed desktop grant break adjacency',()=>{
  const {signals,after,findings} = harness();
  const first = signals.begin('desktop_click',{});
  const concurrent = signals.begin('desktop_status',{});
  signals.finish(concurrent,{});
  signals.finish(first,input);
  after('desktop_observe',{},view);
  const interrupted = signals.begin('desktop_click',{});
  signals.reset();
  signals.finish(interrupted,input);
  after('desktop_observe',{},view);
  assert.deepEqual(findings,[]);
});

test('a later read or an unknown window owner does not count as an immediate repeat',()=>{
  const findings:string[] = [];
  let now=0;
  const signals=new DesktopReportSignals(rule=>findings.push(rule),()=>now);
  signals.finish(signals.begin('desktop_key',{}),input);
  now=5001;
  signals.finish(signals.begin('desktop_observe',{}),view);
  const noPid={...view.window,pid:undefined};
  signals.finish(signals.begin('desktop_key',{}),{...input,window:noPid});
  signals.finish(signals.begin('desktop_observe',{}),{...view,window:noPid});
  assert.deepEqual(findings,[]);
});

test('full acknowledgment with a generic unknown outcome is distinct from a legitimate Save As transition',()=>{
  const {after,findings} = harness();
  const args={steps:[{text:'PRIVATE'}, {key:'Return'}]};
  const receipt={completedSteps:2,postObservation:'unavailable'};
  after('desktop_sequence',args,{...receipt,outcome:'dispatched',reason:'window_changed'});
  after('desktop_sequence',args,{...receipt,uncertainStep:2},'action_outcome_unknown');
  after('desktop_sequence',args,{...receipt,completedSteps:1},'action_outcome_unknown');
  after('desktop_sequence',args,{...receipt,postObservation:'not_attempted'},'action_outcome_unknown');
  after('desktop_sequence',args,receipt,'action_outcome_unknown');
  assert.deepEqual(findings,['desktop.sequence.acknowledged-unknown']);
});

test('driver failure can be returned as an error or as the reason for an unavailable post-observation',()=>{
  const {after,findings} = harness();
  after('desktop_windows',{}, {},'driver_unavailable');
  after('desktop_click',{}, {...input,postObservation:'unavailable',reason:'driver_disconnected'});
  after('desktop_windows',{}, {},'desktop_paused');
  after('desktop_key',{}, {...input,postObservation:'unavailable',reason:'PRIVATE'});
  assert.deepEqual(findings,['desktop.driver.unavailable','desktop.driver.unavailable']);
});
