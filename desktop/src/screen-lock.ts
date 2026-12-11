import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {DesktopError} from './consent.js';

const exec=promisify(execFile);
type Probe=()=>Promise<boolean>;
const run=async(command:string,args:string[])=>(await exec(command,args,{timeout:1500,maxBuffer:256*1024})).stdout.trim();

export class ScreenLock {
  private probes:Probe[]=[];
  private discoverAfter=0;

  async check(){
    if(process.platform!=='linux')return;
    if(Date.now()>=this.discoverAfter){
      const available=await this.discover();
      if(this.probes.length && !available.length)throw new DesktopError('screen_lock_state_unavailable');
      this.probes=available;
      this.discoverAfter=Date.now()+30_000;
    }
    for(const probe of this.probes){
      let locked;
      try{locked=await probe();}catch{this.discoverAfter=0;throw new DesktopError('screen_lock_state_unavailable');}
      if(locked)throw new DesktopError('screen_locked');
    }
  }

  private async discover(){
    const probes:Probe[]=[];
    const id=process.env.XDG_SESSION_ID;
    if(id && /^[a-zA-Z0-9._-]+$/.test(id)){
      const login:Probe=async()=>{
        const value=await run('loginctl',['show-session',id,'--property=LockedHint','--value']);
        if(value!=='yes' && value!=='no')throw Error('invalid lock state');
        return value==='yes';
      };
      if(await login().then(()=>true,()=>false))probes.push(login);
    }
    if(!process.env.DBUS_SESSION_BUS_ADDRESS)return probes;
    const call=(service:string,object:string,method:string)=>run('gdbus',['call','--session','--dest',service,'--object-path',object,'--method',method]);
    const names=await call('org.freedesktop.DBus','/org/freedesktop/DBus','org.freedesktop.DBus.ListNames').catch(()=>'');
    let advertised=false;
    for(const service of ['org.freedesktop.ScreenSaver','org.gnome.ScreenSaver']){
      if(!names.includes("'"+service+"'"))continue;
      advertised=true;
      const probe:Probe=async()=>{
        const state=await call(service,'/'+service.replaceAll('.','/'),service+'.GetActive');
        if(!/^\((true|false),?\)$/.test(state))throw Error('invalid lock state');
        return state.includes('true');
      };
      if(await probe().then(()=>true,()=>false))probes.push(probe);
    }
    if(advertised && !probes.length)throw new DesktopError('screen_lock_state_unavailable');
    return probes;
  }
}
