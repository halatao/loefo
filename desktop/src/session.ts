import {randomUUID} from 'node:crypto';
import {createServer, type Server} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {Consent, DesktopError} from './consent.js';
import {RustDriver, type Driver, type Image} from './driver.js';
import {windowImage, windowPoint, type ImageView, type Rect} from './image.js';

interface WindowInfo {id:number; app:string; title:string; pid?:number; focused:boolean; bounds:Rect}
interface Element {index:number; role:string; name?:string; text?:string; value?:string|number; states?:string[]; actions?:string[]}
interface Snapshot {id:string; target:WindowInfo; snapshot?:string; elements:Element[]; view?:ImageView}
export interface ObservationArgs {windowId:number; focus?:boolean; query?:string}
export interface CaptureArgs {windowId:number; focus?:boolean; format?:'png'|'jpeg'; maxWidth?:number; crop?:Rect}
export type Action =
  | {kind:'click'; windowId:number; observationId:string; elementIndex?:number; x?:number; y?:number}
  | {kind:'type'; windowId:number; observationId:string; text:string; elementIndex?:number}
  | {kind:'key'; windowId:number; observationId:string; key:string};
interface Output {body:Record<string,unknown>; image?:Image}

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
  return [{index:n.index,role:n.role,name:typeof n.name==='string'?n.name.slice(0,300):undefined,
    text:!protectedText&&typeof text==='string'?text.slice(0,1000):undefined,
    value:protectedText?undefined:typeof value==='number'?value:typeof value==='string'?value.slice(0,250):undefined,
    states:states.filter(s=>['focused','selected','checked','editable','expanded','pressed','disabled','protected'].includes(s)),
    actions:Array.isArray(n.actions)?n.actions.filter((s:unknown)=>typeof s==='string' && s).slice(0,8):undefined}];
}

export class DesktopSession {
  private snapshot?:Snapshot;
  private driver?:Driver;
  private epoch?:string;
  private lease?:Server;
  private idle?:NodeJS.Timeout;
  private busy=false;

  constructor(private consent:Pick<Consent,'read'|'set'|'lease'>, private createDriver:()=>Driver=()=>new RustDriver()) {}

  async status(){
    const grant=await this.consent.read();
    return {access:grant.access,backend:'linux-x11',driverVersion:'0.7.68',controllerActive:!!this.driver,
      operations:['windows','observe','click','type','key','screenshot','handoff']};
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
  }
  private async run<T>(operation:(driver:Driver,epoch:string)=>Promise<T>) {
    if(this.busy) throw new DesktopError('desktop_busy');
    this.busy=true;
    if(this.idle) clearTimeout(this.idle);
    try {
      const grant=await this.consent.read();
      if(grant.access!=='allowed') {this.stop();throw new DesktopError('desktop_'+grant.access);}
      const driver=await this.begin(grant.epoch);
      const guarded:Driver={close:()=>{},call:async(name,args)=>{
        await this.authorized(grant.epoch);
        const packet=await driver.call(name,args);
        await this.authorized(grant.epoch);
        return packet;
      }};
      const result=await operation(guarded,grant.epoch);
      await this.authorized(grant.epoch);
      return result;
    } catch(error) {
      if(error instanceof DesktopError && ['driver_unavailable','driver_disconnected','driver_version_mismatch'].includes(error.code))this.stop();
      throw error;
    } finally {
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

  private async target(driver:Driver, windowId:number, focus=false) {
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

  private async read(driver:Driver, target:WindowInfo, query?:string):Promise<Output> {
    const {data}=await driver.call('get_app_state',{window_id:target.id,include_screenshot:false,max_nodes:800,max_tree_bytes:query?0:24_000,tree_detail:'compact'});
    const window=data.window_context && summarizeWindow(data.window_context);
    if(data.window_error || !window || !sameWindow(target,window))throw new DesktopError('window_changed');
    let nodes=data.accessibility_tree, truncated=!!(data.accessibility_tree_partial||data.accessibility_tree_truncated);
    const available=data.tree_scoped===true && !data.accessibility_error && Array.isArray(nodes) && typeof data.snapshot_id==='string';
    if(available && query){
      const page=(await driver.call('get_tree_page',{snapshot_id:data.snapshot_id,query,tree_detail:'compact'})).data;
      if(page.snapshot_id!==data.snapshot_id || !Array.isArray(page.nodes))throw new DesktopError('tree_unavailable');
      nodes=page.nodes;truncated=page.next_offset!=null;
    }
    const elements:Element[]=available?nodes.slice(0,220).flatMap(summarizeElement):[];
    const id=randomUUID();
    this.snapshot={id,target:window,snapshot:available?data.snapshot_id:undefined,elements};
    return {body:{window,observationId:id,accessibility:available?'available':'unavailable',elements,truncated:available&&(truncated||nodes.length>220)}};
  }

  observe(args:ObservationArgs) {
    return this.run(async driver=>{
      this.snapshot=undefined;
      const window=await this.target(driver,args.windowId,args.focus);
      return this.read(driver,window,args.query);
    });
  }

  screenshot(args:CaptureArgs) {
    return this.run(async driver=>{
      this.snapshot=undefined;
      const target=await this.target(driver,args.windowId,args.focus);
      if(!target.focused)throw new DesktopError('window_not_focused');
      const packet=await driver.call('screenshot',{window_id:target.id,raise_window:false,format:args.crop?'png':args.format??'jpeg',max_width:args.maxWidth??1600,max_height:1600,max_bytes:3*1024*1024});
      const current=await this.target(driver,target.id);
      if(!current.focused || !sameView(current,target)|| packet.data.window_title!==current.title)throw new DesktopError('window_changed');
      const {image,view}=windowImage(packet,args.crop);
      const id=randomUUID();this.snapshot={id,target:current,elements:[],view};
      return {image,body:{window:current,observationId:id,width:view.width,height:view.height,format:image.mimeType,
        coordinateSpace:'returned image pixels',coordinateClickAvailable:view.coordinateWidth===current.bounds.width&&view.coordinateHeight===current.bounds.height}};
    });
  }

  act(action:Action):Promise<Output> {
    return this.run(async driver=>{
      const s=this.snapshot;
      if(!s || s.id!==action.observationId || s.target.id!==action.windowId)throw new DesktopError('observation_expired');
      this.snapshot=undefined;
      const current=await this.target(driver,action.windowId);
      if(!s.target.focused || !current.focused || !sameView(s.target,current))throw new DesktopError('window_changed');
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

      try {
        const {data}=await driver.call(name,args);
        if(data.ok!==true || data.verified===false)throw new DesktopError('effect_unverified');
        const result=await this.read(driver,current);
        if(!this.snapshot!.target.focused)throw new DesktopError('focus_changed');
        return {...result,body:{...result.body,outcome:data.verified===true?'verified':'dispatched'}};
      }catch(error){
        this.snapshot=undefined;
        if(error instanceof DesktopError && ['desktop_revoked','desktop_paused','consent_changed'].includes(error.code)) throw error;
        if(error instanceof DesktopError && ['driver_unavailable','driver_disconnected'].includes(error.code))this.stop();
        throw new DesktopError('action_outcome_unknown');
      }
    });
  }
}
