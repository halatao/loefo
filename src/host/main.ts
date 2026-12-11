import { setting } from './environment.js';
import path from 'node:path';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { PROTOCOL_VERSION, PilotError, safeCode, safeErrorDetails, actionDiagnosticSchema, idSchema, profileSchema } from '../shared.js';
import { NativeDecoder, encodeMessage } from './codec.js';
import { connectBroker } from './broker-client.js';
import { detectBrowserProfiles } from './browser-profiles.js';
import {extensionIdentities,nativeExtensionChannel} from '../../scripts/distribution/extension-identity.mjs';
import {installation} from '../../scripts/distribution/installation.mjs';
const identities=await extensionIdentities(path.join(import.meta.dirname,'../..'));
const installRoot = setting('INSTALL_ROOT');
const installed = installRoot ? await installation(installRoot) : undefined;
let extensionChannel:'unpacked'|'store';
try{extensionChannel=nativeExtensionChannel(process.argv[2],identities,installed?.config.installKind??'unpacked');}
catch{process.stderr.write('Unrecognized extension origin.\n');process.exit(1);}
const peer=await connectBroker('extension');let registered=false;
const pending=new Map<string,{resolve:(data:any)=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout}>();
function send(message:unknown){try{process.stdout.write(encodeMessage(message));}catch{peer.close();process.exit(1);}}
peer.handler=async(command,payload)=>{
  if(command!=='browser'||!registered)throw new PilotError('unknown_command');
  if(payload?.command==='update.activate'){
    await new Promise<void>((resolve,reject)=>process.stdout.write(encodeMessage({event:'browser-reload',updateId:payload.payload?.updateId}),error=>error?reject(error):resolve()));
    return {sent:true};
  }
  return new Promise((resolve,reject)=>{
    const requestId=randomUUID(),timer=setTimeout(()=>{pending.delete(requestId);reject(new PilotError('browser_timeout'));},120000);
    pending.set(requestId,{resolve,reject,timer});send({event:'browser-command',id:requestId,...payload});
  });
};
peer.onclose=()=>{for(const p of pending.values())clearTimeout(p.timer);process.exit(0);};
const decoder=new NativeDecoder(),seen=new Set<string>();
process.stdin.on('data',data=>{
  try{for(const raw of decoder.push(data)){
    if((raw as any)?.event==='browser-result'){
      const m=z.object({event:z.literal('browser-result'),id:idSchema,ok:z.boolean(),data:z.unknown().optional(),code:z.string().optional(),details:actionDiagnosticSchema.optional()}).strict().parse(raw);
      const details=actionDiagnosticSchema.safeParse(m.details??(m.data as any)?.details);
      const p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);if(m.ok)p.resolve(m.data);else p.reject(new PilotError(m.code??'browser_error',undefined,details.success?details.data:undefined));}continue;
    }
    const m=z.object({id:idSchema,version:z.literal(PROTOCOL_VERSION),command:z.string().max(40),sessionId:z.string().max(100).default('panel'),payload:z.unknown().optional()}).strict().parse(raw);
    if(seen.has(m.id)){send({id:m.id,ok:false,code:'duplicate_request'});continue;}seen.add(m.id);if(seen.size>2000)seen.delete(seen.values().next().value!);
    const operation=async()=>{
      if(m.command==='hello'){
        if(registered)throw new PilotError('already_registered');const {managedProfile,nativeLifecycleVersion,extensionChannel:claimedChannel,...declared}=profileSchema.parse(m.payload);
        const metadata=peer.capabilities?.profileMetadataVersion===1?{managedProfile:setting('MANAGED_PROFILE')||undefined,nativeLifecycleVersion:1}:{};
        if(extensionChannel==='store'&&peer.capabilities?.extensionIdentityVersion!==1)throw new PilotError('broker_update_required');
        const provenance=peer.capabilities?.extensionIdentityVersion===1?{extensionChannel}:{};
        const p=await peer.call('profile.register',profileSchema.parse({...declared,...metadata,...provenance}));registered=true;return p;
      }
      if(!registered)throw new PilotError('profile_required');
      if(m.command==='profile.detect')return detectBrowserProfiles(m.payload,identities[extensionChannel]);
      if(m.command==='profile.update')return peer.call(m.command,m.payload);
      return peer.call('host',{command:m.command,payload:m.payload,sessionId:m.sessionId});
    };
    void operation().then(data=>send({id:m.id,ok:true,data}),error=>send({id:m.id,ok:false,code:safeCode(error),details:safeErrorDetails(error)}));
  }}catch{process.stderr.write('Invalid native message.\n');peer.close();process.exit(1);}
});
process.stdin.on('end',()=>{peer.close();process.exit(0);});
