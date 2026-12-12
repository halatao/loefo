import {randomUUID} from 'node:crypto';
import {createServer, type Server} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {Consent, DesktopError, type InputReceipt} from './consent.js';
import {ScreenLock} from './screen-lock.js';
import {DriverBeforeSendError, RustDriver, type Driver, type Image} from './driver.js';
import {windowImage, windowPoint, type ImageView, type Rect} from './image.js';
import {matchExpectation, type ClickExpectation} from './expectation.js';

interface WindowInfo {id:number; app:string; title:string; pid?:number; focused:boolean; bounds:Rect}
interface Element {index:number; parentIndex?:number; role:string; name?:string; text?:string; value?:string|number; states?:string[]; actions?:string[]}
interface Snapshot {id:string; target:WindowInfo; snapshot?:string; elements:Element[]; view?:ImageView; capture?:CaptureArgs}
export interface ObservationArgs {windowId?:number; focus?:boolean; query?:string}
export interface CaptureArgs {windowId?:number; focus?:boolean; format?:'png'|'jpeg'; maxWidth?:number; crop?:Rect}
export type Action =
  | {kind:'click'; windowId:number; observationId:string; elementIndex?:number; x?:number; y?:number; expect?:ClickExpectation}
  | {kind:'type'; windowId:number; observationId:string; text:string; elementIndex?:number}
  | {kind:'key'; windowId:number; observationId:string; key:string};
export type KeyStep={key:string}|{text:string};
interface Output {body:Record<string,unknown>; image?:Image}
interface SessionDriver extends Driver {dispatch: Driver['call']}

function accessFailure(error: unknown): boolean {
  return error instanceof DesktopError && ['desktop_revoked','desktop_paused','consent_changed','screen_locked','screen_lock_state_unavailable'].includes(error.code);
}
function driverLost(error: unknown): boolean {
  return error instanceof DesktopError && ['driver_unavailable','driver_disconnected','driver_version_mismatch'].includes(error.code);
}

function summarizeWindow(w: Record<string,any>):WindowInfo | undefined {
  const b = w.bounds;
  if (w.backend !== 'x11' || !Number.isSafeInteger(w.window_id) || !b || ![b.x,b.y,b.width,b.height].every(Number.isSafeInteger) || b.width<1 || b.height<1) return;
  return {id:w.window_id, app:String(w.app_id||w.wm_class||'').slice(0,200),title:String(w.title||'').slice(0,1024),
    pid:Number.isSafeInteger(w.pid)?w.pid:undefined, focused:w.focused===true, bounds:{x:b.x,y:b.y,width:b.width,height:b.height}};
}
function sameWindow(a:WindowInfo,b:WindowInfo) { return a.id===b.id && a.pid===b.pid && a.app===b.app; }
function sameView(a:WindowInfo,b:WindowInfo) {
  return sameWindow(a,b) && a.title===b.title && a.bounds.x===b.bounds.x && a.bounds.y===b.bounds.y && a.bounds.width===b.bounds.width && a.bounds.height===b.bounds.height;
}
function summarizeElement(n:Record<string,any>):Element[] {
  if (!Number.isSafeInteger(n.index) || typeof n.role!=='string') return [];
  const states:string[] = Array.isArray(n.states)?n.states.filter((s:unknown)=>typeof s==='string'): [];
  const protectedText = /password|protected/i.test(n.role) || states.includes('protected');
  const text = n.text?.content, value=n.value?.text ?? n.value?.current;
  const displayStates=[...new Set(states.filter(s=>['focused','selected','checked','editable','expanded','pressed','disabled','protected','showing'].includes(s)))];
  const actions=Array.isArray(n.actions)?n.actions.filter((s:unknown)=>typeof s==='string' && s).slice(0,8):[];
  const parentIndex=Number.isSafeInteger(n.parent_index)&&n.parent_index>=0&&n.parent_index!==n.index?n.parent_index:undefined;
  return [{index:n.index,parentIndex,role:n.role,name:typeof n.name==='string'?n.name.slice(0,300):undefined,
    text:!protectedText&&typeof text==='string'&&text!==n.name?text.slice(0,1000):undefined,
    value:protectedText?undefined:typeof value==='number'?value:typeof value==='string'?value.slice(0,250):undefined,
    states:displayStates.length?displayStates:undefined, actions:actions.length?actions:undefined}];
}

export class DesktopSession {
  private snapshot?:Snapshot;
  private driver?:Driver;
  private epoch?:string;
  private lease?:Server;
  private idle?:NodeJS.Timeout;
  private busy=false;

  constructor(private consent:Pick<Consent,'read'|'set'|'lease'>, private createDriver:()=>Driver=()=>new RustDriver(), private lock:Pick<ScreenLock,'check'>=new ScreenLock()) {}

  async status(){
    const grant=await this.consent.read();
    return {access:grant.access,backend:'linux-x11',driverVersion:'0.7.68',controllerActive:!!this.driver,
      operations:['windows','observe','click','type','key','sequence','screenshot','handoff','route']};
  }
  async handoff() {
    await this.consent.set('paused');
    this.stop();
    return {access:'paused',resume:'Run loefo-desktop allow in your desktop session.'};
  }
  stop(){
    this.epoch=undefined;
    this.snapshot=undefined;
    if(this.idle) clearTimeout(this.idle);
    this.driver?.close();
    this.driver=undefined;
    this.lease?.close();
    this.lease=undefined;
  }
  async consentChanged(){
    const grant=await this.consent.read().catch(()=>undefined);
    if(this.epoch && (grant?.access!=='allowed' || grant.epoch!==this.epoch)) this.stop();
  }
  private async begin(epoch:string) {
    if(this.epoch && this.epoch!==epoch) this.stop();
    if(!this.lease) {
      const lease=createServer(socket=>socket.destroy());
      try { await new Promise<void>((resolve,reject)=>{ lease.once('error',reject);lease.listen(this.consent.lease,()=>resolve()); }); }
      catch {throw new DesktopError('desktop_in_use');}
      lease.unref();this.lease=lease;
    }
    this.epoch=epoch;
    this.driver??=this.createDriver();
    return this.driver;
  }
  private async authorized(epoch:string) {
    const current=await this.consent.read();
    if(current.access!=='allowed')throw new DesktopError('desktop_'+current.access);
    if(current.epoch!==epoch || this.epoch!==epoch)throw new DesktopError('consent_changed');
    try {await this.lock.check();} catch(error){await this.consent.set('paused');this.stop();throw error;}
  }
  private async run<T>(operation:(driver:SessionDriver,epoch:string)=>Promise<T>, receipt?:InputReceipt) {
    if(this.busy) throw new DesktopError('desktop_busy');
    this.busy=true;
    if(this.idle) clearTimeout(this.idle);
    let disconnect=false;
    try {
      const grant=await this.consent.read();
      if(grant.access!=='allowed') {this.stop();throw new DesktopError('desktop_'+grant.access);}
      const driver=await this.begin(grant.epoch);
      const call=async(name:string,args:Record<string,unknown>,input:boolean)=>{
        await this.authorized(grant.epoch);
        if(input && receipt)receipt.uncertainStep=receipt.completedSteps+1;
        const packet=await driver.call(name,args).catch(async error=>{
          if(input && receipt && error instanceof DriverBeforeSendError)delete receipt.uncertainStep;
          if(driverLost(error))disconnect=true;
          await this.authorized(grant.epoch);
          throw error;
        });
        if(input && receipt && packet.data.ok===true) {
          receipt.completedSteps++;
          delete receipt.uncertainStep;
        }
        await this.authorized(grant.epoch);
        return packet;
      };
      const guarded:SessionDriver={close:()=>{},call:(name,args)=>call(name,args,false),dispatch:(name,args)=>call(name,args,true)};
      const result=await operation(guarded,grant.epoch);
      await this.authorized(grant.epoch);
      return result;
    } catch(error) {
      if(driverLost(error))disconnect=true;
      if(receipt){
        if(accessFailure(error)) {
          this.snapshot=undefined;
          if(receipt.postObservation==='observed')receipt.postObservation='unavailable';
        } else if(receipt.uncertainStep!==undefined) {
          throw new DesktopError('action_outcome_unknown',receipt);
        }
        if(error instanceof DesktopError)throw new DesktopError(error.code,receipt);
      }
      throw error;
    } finally {
      if(disconnect)this.stop();
      this.busy=false;
      if(this.driver) {this.idle=setTimeout(()=>this.stop(),120_000);this.idle.unref();}
    }
  }

  private async list(driver:Driver) {
    const {data}=await driver.call('list_windows',{});
    if(data.backend!=='x11'||!Array.isArray(data.windows))throw new DesktopError('window_list_unavailable');
    return data.windows.map((w:Record<string,any>)=>summarizeWindow(w)).filter((w:WindowInfo|undefined):w is WindowInfo=>!!w) as WindowInfo[];
  }
  windows() { return this.run(async driver=>({windows:await this.list(driver)})); }

  private async target(driver:Driver, windowId:number|undefined, focus=false) {
    if(windowId===undefined){
      const active=(await this.list(driver)).filter(w=>w.focused);
      if(active.length!==1)throw new DesktopError('focused_window_unavailable');
      return active[0];
    }
    const find=async()=>{
      const window=(await this.list(driver)).find(w=>w.id===windowId);
      if(!window)throw new DesktopError('window_not_found');
      return window;
    };
    let w=await find();
    if(focus && !w.focused) {
      const activated=await driver.call('activate_window',{window_id:w.id});
      if(activated.data.ok!==true)throw new DesktopError('window_focus_failed');
      for(let i=0;i<5;i++){
        const next=await find();
        if(!sameWindow(w,next))throw new DesktopError('window_changed');
        w=next;
        if(w.focused)break;
        await delay(50);
      }
      if(!w.focused)throw new DesktopError('window_focus_failed');
    }
    return w;
  }

  private async read(driver:Driver, target:WindowInfo, query?:string, requireFocused=false) {
    const {data}=await driver.call('get_app_state',{window_id:target.id,include_screenshot:false,max_nodes:query?800:220,max_tree_bytes:query?0:24_000,tree_detail:'compact'});
    const window=data.window_context && summarizeWindow(data.window_context);
    if(data.window_error || !window || !sameWindow(target,window))throw new DesktopError('window_changed');
    let nodes=data.accessibility_tree, truncated=!!(data.accessibility_tree_partial||data.accessibility_tree_truncated);
    const available=data.tree_scoped===true && !data.accessibility_error && Array.isArray(nodes) && typeof data.snapshot_id==='string';
    if(available && (query || (!nodes.length && truncated))){
      const page=(await driver.call('get_tree_page',{snapshot_id:data.snapshot_id,...(query?{query}:{interactive_only:true}),tree_detail:'compact'})).data;
      if(page.snapshot_id!==data.snapshot_id || !Array.isArray(page.nodes))throw new DesktopError('tree_unavailable');
      nodes=page.nodes;truncated=page.next_offset!=null;
    }
    const elements:Element[]=available?nodes.slice(0,220).flatMap(summarizeElement):[];
    if(requireFocused){
      const active=await this.target(driver,undefined);
      if(!window.focused || !sameView(active,window))throw new DesktopError('window_changed');
    }
    const id=randomUUID();
    this.snapshot={id,target:window,snapshot:available?data.snapshot_id:undefined,elements};
    return {body:{window,observationId:id,accessibility:available?'available':'unavailable',elements,truncated:available&&(truncated||nodes.length>220)}};
  }

  observe(args:ObservationArgs) {
    return this.run(async driver=>{
      this.snapshot=undefined;
      const window=await this.target(driver,args.windowId,args.focus);
      return this.read(driver,window,args.query,args.windowId===undefined);
    });
  }

  private async capture(driver:Driver,target:WindowInfo,args:CaptureArgs):Promise<Output> {
    if(!target.focused)throw new DesktopError('window_not_focused');
    const packet=await driver.call('screenshot',{window_id:target.id,raise_window:false,format:args.crop?'png':args.format??'jpeg',max_width:args.maxWidth??1600,max_height:1600,max_bytes:3*1024*1024});
    const current=await this.target(driver,target.id);
    if(!current.focused || !sameView(current,target)|| packet.data.window_title!==current.title)throw new DesktopError('window_changed');
    const {image,view}=windowImage(packet,args.crop);
    const id=randomUUID();this.snapshot={id,target:current,elements:[],view,capture:args};
    return {image,body:{window:current,observationId:id,width:view.width,height:view.height,format:image.mimeType,
      coordinateSpace:'returned image pixels',coordinateClickAvailable:view.coordinateWidth===current.bounds.width&&view.coordinateHeight===current.bounds.height}};
  }

  screenshot(args:CaptureArgs) {
    return this.run(async driver=>{
      this.snapshot=undefined;
      const target=await this.target(driver,args.windowId,args.focus);
      return this.capture(driver,target,args);
    });
  }

  private async readExpected(driver:Driver,previous:Snapshot,expect:ClickExpectation):Promise<Output> {
    const started=performance.now(), budget=expect.waitMs??0;
    for(let reads=1;;reads++) {
      const result=await this.read(driver,previous.target,undefined,true);
      const evidence=matchExpectation(expect,result.body.elements,result.body.accessibility==='available',result.body.truncated);
      const elapsedMs=Math.round(performance.now()-started);
      if(evidence.matches.length || reads>=5 || elapsedMs>=budget) {
        return {...result,body:{...result.body,expectation:{...evidence,reads,elapsedMs}}};
      }
      await delay(Math.min(Math.ceil(budget/4),budget-elapsedMs));
    }
  }

  private async afterInput(driver:Driver,previous:Snapshot):Promise<Output>{
    if(previous.capture){
      const current=await this.target(driver,previous.target.id);
      if(!sameWindow(previous.target,current)||!current.focused)throw new DesktopError('window_changed');
      // Keep the visual region the caller was using. A resized window requires a new whole-window view.
      const resized=previous.target.bounds.width!==current.bounds.width||previous.target.bounds.height!==current.bounds.height;
      return this.capture(driver,current,resized?{...previous.capture,crop:undefined}:previous.capture);
    }
    const result=await this.read(driver,previous.target);
    if(!this.snapshot?.target.focused)throw new DesktopError('window_changed');
    return result;
  }

  private async consume(driver:Driver,windowId:number,id:string) {
    const s=this.snapshot;
    if(!s || s.id!==id || s.target.id!==windowId)throw new DesktopError('observation_expired');
    this.snapshot=undefined;
    const current=await this.target(driver,windowId);
    if(!s.target.focused || !current.focused || !sameView(s.target,current))throw new DesktopError('window_changed');
    return s;
  }

  private unavailable(receipt:InputReceipt,outcome:'stopped'|'dispatched'|'verified',error:unknown):Output {
    this.snapshot=undefined;
    receipt.postObservation='unavailable';
    if(accessFailure(error))throw error;
    const reason=error instanceof DesktopError?error.code:'observation_failed';
    return {body:{outcome,...receipt,reason,nextStep:'Inspect the focused window with desktop_observe. Continue from its current state. Do not replay acknowledged input.'}};
  }

  private async finishInput(receipt:InputReceipt,outcome:'dispatched'|'verified',observe:()=>Promise<Output>):Promise<Output>{
    try {
      const observed=await observe();
      receipt.postObservation='observed';
      return {...observed,body:{...observed.body,outcome,...receipt}};
    }catch(error){return this.unavailable(receipt,outcome,error);}
  }

  sequence(windowId:number,observationId:string,steps:KeyStep[]):Promise<Output>{
    if(!steps.length||steps.length>8)throw new DesktopError('invalid_keyboard_sequence');
    for(const step of steps)if('text' in step && /[\x00-\x1f\x7f]/.test(step.text))throw new DesktopError('use_separate_key_for_control_character');
    const receipt:InputReceipt={completedSteps:0,postObservation:'not_attempted'};
    return this.run(async driver=>{
      const s=await this.consume(driver,windowId,observationId);
      for(const step of steps){
        if(receipt.completedSteps){
          try{
            const current=await this.target(driver,windowId);
            if(!current.focused || !sameView(s.target,current))throw new DesktopError('window_changed');
          }catch(error){return this.unavailable(receipt,'stopped',error);}
        }
        const {data}=await driver.dispatch('key' in step?'press_key':'type_text',{window_id:windowId,delivery:'focus',...step});
        if(data.ok!==true || data.verified===false)throw new DesktopError('action_outcome_unknown');
      }
      return this.finishInput(receipt,'dispatched',()=>this.afterInput(driver,s));
    },receipt);
  }

  act(action:Action):Promise<Output> {
    if(action.kind==='type' && action.elementIndex===undefined && /[\x00-\x1f\x7f]/.test(action.text))throw new DesktopError('use_separate_key_for_control_character');
    const receipt:InputReceipt={completedSteps:0,postObservation:'not_attempted'};
    return this.run(async driver=>{
      const s=await this.consume(driver,action.windowId,action.observationId);
      const current=s.target;
      const target={window_id:current.id};
      let name:string, args:Record<string,unknown>;
      if(action.kind==='key'){
        name='press_key';args={...target,key:action.key,delivery:'focus'};
      }else if(action.elementIndex!==undefined){
        const element=s.elements.find(e=>e.index===action.elementIndex);
        if(!element || !s.snapshot)throw new DesktopError('element_not_observed');
        args={...target,element_index:element.index,snapshot_id:s.snapshot};
        if(action.kind==='type'){name='set_value';args.value=action.text;}
        else if(element.actions?.includes('click')){name='perform_action';args.action='click';}
        else {name='click';}
      }else if(action.kind==='type'){
        name='type_text';args={...target,text:action.text,delivery:'focus'};
      }else {
        if(!s.view || action.x===undefined || action.y===undefined)throw new DesktopError('image_observation_required');
        name='click';args={...target,...windowPoint(s.view,current.bounds,action.x,action.y),relative:true,delivery:'focus'};
      }

      const {data}=await driver.dispatch(name,args);
      if(data.ok!==true || data.verified===false)throw new DesktopError('action_outcome_unknown');
      const expect=action.kind==='click'?action.expect:undefined;
      const result=await this.finishInput(receipt,data.verified===true?'verified':'dispatched',
        ()=>expect?this.readExpected(driver,s,expect):this.afterInput(driver,s));
      if(expect && receipt.postObservation==='unavailable')result.body.expectation={status:'unavailable',matches:[]};
      return result;
    },receipt);
  }
}
