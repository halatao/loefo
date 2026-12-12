import {McpServer, type CallToolResult} from '@modelcontextprotocol/server';
import {StdioServerTransport} from '@modelcontextprotocol/server/stdio';
import {z} from 'zod';
import {Consent, DesktopError, revokeAll, x11Available} from './consent.js';
import {DesktopSession} from './session.js';
import {clickExpectation} from './expectation.js';
import type {Image} from './driver.js';
import {configureReporting, initializeReporting, publicReportingEndpoint, reportingStatus, SilentReporter} from '../../src/host/reporting-client.js';
import {DesktopReportSignals, desktopReportingDirectory} from './reporting.js';

declare const __LOEFO_DESKTOP_VERSION__: string;
const version=typeof __LOEFO_DESKTOP_VERSION__==='string'?__LOEFO_DESKTOP_VERSION__:'0.0.0-dev';
const command=process.argv[2] ?? 'help';
const text=(value:unknown)=>({type:'text' as const,text:JSON.stringify(value)});

async function serve(consent:Consent) {
  const session=new DesktopSession(consent);
  const reporter=new SilentReporter('desktop',version,desktopReportingDirectory());
  const signals=new DesktopReportSignals(rule=>reporter.record(rule));
  const watcher=consent.subscribe(()=>{signals.reset();void session.consentChanged().catch(()=>session.stop());});
  const server=new McpServer({name:'loefo-desktop',version});
  const windowId=z.number().int().positive();
  const observationId=z.string().uuid();
  const key=z.string().min(1).max(90).regex(/^[A-Za-z0-9_+-]+$/);
  const pixel=z.number().int().nonnegative();
  const region=z.object({x:pixel,y:pixel,width:z.number().int().positive(),height:z.number().int().positive()}).strict();
  function tool<S extends z.ZodRawShape>(name:string,description:string,shape:S,
      handler:(args:z.infer<z.ZodObject<S>>)=>Promise<{body:unknown;image?:Image}>) {
    const schema=z.object(shape).strict();
    server.registerTool(name,{description,inputSchema:schema},async (input)=>{
      const call=signals.begin(name,input);
      let output;
      try {
        output=await handler(input as z.infer<z.ZodObject<S>>);
      }catch(error){
        const code=error instanceof DesktopError?error.code:'desktop_unavailable';
        signals.finish(call,error instanceof DesktopError?error.details:undefined,code);
        const advice=code==='action_outcome_unknown'?'Inspect the actual effect. Keep confirmed steps and do not replay uncertain input automatically.':
          code==='desktop_revoked'||code==='desktop_paused'?'The user can run loefo-desktop allow in this X11 session.':
          code==='use_separate_key_for_control_character'?'Keep text literal. Send Return or Tab as a separate key or keyboard sequence step. The previous observation is still valid.':
          code==='window_changed'||code==='observation_expired'?'Observe the intended window again.':undefined;
        return {isError:true,content:[text({code,advice,...(error instanceof DesktopError?error.details:undefined)})]};
      }
      signals.finish(call,output.body);
      return {content:[text(output.body),...(output.image?[output.image]:[])]} satisfies CallToolResult;
    });
  }
  tool('desktop_status','Get the local Linux Desktop permission state and capabilities.',{},async()=>({body:await session.status()}));
  tool('desktop_windows','List windows in the authorized X11 session and identify the focused one.',{},async()=>({body:await session.windows()}));
  tool('desktop_observe','Read a window’s accessible elements. Omit windowId to observe the focused app directly. Confirm its identity in the result. For a known window ID, focus=true brings it forward. Use query to search a large tree. Returned element indexes belong to this observation.',{windowId:windowId.optional(),focus:z.boolean().optional(),query:z.string().min(1).max(200).optional()},args=>session.observe(args));
  tool('desktop_screenshot','Return an MCP image of the target window. Omit windowId to see the currently focused window directly. Confirm its identity in the result. Optional crop uses pixels of the preview at maxWidth and returns PNG. Click using coordinates in the returned image.',{windowId:windowId.optional(),focus:z.boolean().optional(),maxWidth:z.number().int().min(64).max(3200).optional(),format:z.enum(['png','jpeg']).optional(),crop:region.optional()},args=>session.screenshot(args));
  tool('desktop_click','Click an observed element or image point once. With expect.anyOf, the same response returns literal accessibility matches in the focused target window. Optional waitMs allows read-only retries.',{windowId,observationId,elementIndex:pixel.optional(),x:pixel.optional(),y:pixel.optional(),expect:clickExpectation.optional()},args=>{
    if(args.elementIndex===undefined?(args.x===undefined || args.y===undefined):(args.x!==undefined || args.y!==undefined))throw new DesktopError('choose_element_or_image_point');
    return session.act({...args,kind:'click'});
  });
  tool('desktop_type','Use elementIndex to replace an observed editable value, including multi-line text. Focused typing accepts one line. completedSteps reports acknowledged input, postObservation describes the subsequent read.',{windowId,observationId,text:z.string().max(8000),elementIndex:pixel.optional()},args=>session.act({...args,kind:'type'}));
  tool('desktop_key','Press one key or chord in the confirmed window, such as Return or Ctrl+s. An action starting from an image returns an updated image of the same region.',{windowId,observationId,key},args=>session.act({...args,kind:'key'}));
  const step=z.union([z.object({key}).strict(),z.object({text:z.string().min(1).max(2000)}).strict()]);
  tool('desktop_sequence','Enter up to eight known keys or one-line text steps in one confirmed window. completedSteps counts acknowledged inputs; uncertainStep identifies a possibly sent input (one-based). If postObservation is unavailable, inspect the active window and continue from the receipt.',{windowId,observationId,steps:z.array(step).min(1).max(8)},args=>session.sequence(args.windowId,args.observationId,args.steps));
  tool('desktop_handoff','Pause desktop access including images and input. Only the user can resume it from their desktop session.',{},async()=>({body:await session.handoff()}));

  function close(){reporter.close();watcher.close();session.stop();}
  server.server.onclose=close;
  process.once('SIGTERM',()=>{close();process.exit(0);});
  process.once('SIGINT',()=>{close();process.exit(0);});
  process.stdin.once('end',()=>{close();void server.close();});
  try {await server.connect(new StdioServerTransport());}catch(error){close();throw error;}
}

async function main(){
  if(command==='--version'||command==='version'){console.log(version);return;}
  if(['help','--help','-h'].includes(command)){
    console.log('loefo-desktop allow | pause | revoke [--all] | status | mcp\nloefo-desktop reporting enable [url] | reporting disable | reporting status\nRun allow in the X11 session you want to share. Pause or revoke stops input and screen sharing. Run allow again to resume. Use revoke --all to stop all of your desktop sessions.');return;
  }
  if(command==='reporting'){
    const args=process.argv.slice(3);
    const directory=desktopReportingDirectory();
    try {
      if(args[0]==='setup' && args.length===2 && ['fresh','existing','disabled'].includes(args[1])){
        const status=await initializeReporting(directory,{fresh:args[1]==='fresh',disable:args[1]==='disabled'});
        if(args[1]==='disabled' && status.enabled) throw new DesktopError('reporting_configuration_failed');
        console.log(status.enabled
          ? 'Loefo sends error and performance counts in the background. Check the destination with ~/.local/bin/loefo-desktop reporting status or turn off with ~/.local/bin/loefo-desktop reporting disable.'
          : 'Diagnostic reporting is off.');
        return;
      }
      if(args[0]==='enable' && args.length<=2) await configureReporting(directory,args[1] ?? publicReportingEndpoint);
      else if(args[0]==='disable' && args.length===1) await configureReporting(directory,null);
      else if(args[0]!=='status' || args.length!==1) throw new DesktopError('unknown_reporting_command');
      console.log(JSON.stringify(await reportingStatus(directory)));
    }catch(error){
      if(error instanceof DesktopError) throw error;
      throw new DesktopError('reporting_configuration_failed');
    }
    return;
  }
  if(command==='revoke' && process.argv.length===4 && process.argv[3]==='--all'){
    await revokeAll();console.log(JSON.stringify({access:'revoked',scope:'all'}));return;
  }
  if(process.argv.length!==3 || !['allow','pause','revoke','status','mcp'].includes(command))throw new DesktopError('unknown_command');
  const unsupported=x11Available();
  if(unsupported){if(command==='status'){console.log(JSON.stringify({access:'unavailable',reason:unsupported}));return;} throw new DesktopError(unsupported);}
  const consent=await Consent.open();
  if(command==='mcp'){await serve(consent);return;}
  if(command==='status'){console.log(JSON.stringify({access:(await consent.read()).access,backend:'linux-x11'}));return;}
  const access=command==='allow'?'allowed':command==='pause'?'paused':'revoked';
  await consent.set(access);console.log(JSON.stringify({access,backend:'linux-x11'}));
}
main().catch(error=>{console.error(error instanceof DesktopError?error.code:'desktop_unavailable');process.exitCode=1;});
