import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,readdir,readFile,writeFile,lstat,readlink,symlink,unlink,rename,cp,rmdir,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {spawn,spawnSync} from 'node:child_process';

const name='loefo-desktop';
const versionPattern=/^\d+\.\d+\.\d+$/;
const packageRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function absolute(value) {
  if(!value||!path.isAbsolute(value))throw new Error('Expected an absolute home or configuration directory.');
  return path.normalize(value);
}
const home=absolute(process.env.HOME);
const root=path.join(absolute(process.env.XDG_DATA_HOME||path.join(home,'.local/share')),name);
const versions=path.join(root,'versions'),current=path.join(root,'current'),receipt=path.join(root,'installation.json');
const launcher=path.join(home,'.local/bin',name);
const binary=path.join(current,'bin',name),skill=path.join(current,'skills',name);
const commandArgs=process.argv.slice(2);

async function stat(file) {
  try{return await lstat(file);}catch(error){if(error.code!=='ENOENT')throw error;}
}
async function directory(file) {
  const info=await stat(file);
  if(!info?.isDirectory()||info.isSymbolicLink())throw new Error('Expected a directory owned by the installation: '+file);
}
async function hash(file) {
  const hasher=createHash('sha256');
  for await(const chunk of createReadStream(file))hasher.update(chunk);
  return hasher.digest('hex');
}
async function inventory(directoryName,relative='',records={}) {
  for(const entry of await readdir(path.join(directoryName,relative),{withFileTypes:true})){
    const key=path.join(relative,entry.name);
    if(entry.isDirectory())await inventory(directoryName,key,records);
    else if(entry.isFile())records[key]=await hash(path.join(directoryName,key));
    else throw new Error('Unexpected non-regular file in package: '+key);
  }
  return records;
}
function sameFiles(expected,actual) {
  return Object.keys(expected).length===Object.keys(actual).length&&Object.entries(expected).every(([file,digest])=>actual[file]===digest);
}
async function save(state) {
  const temp=receipt+'.'+randomUUID();
  await writeFile(temp,JSON.stringify(state)+'\n',{flag:'wx',mode:0o600});await rename(temp,receipt);
}
async function readState() {
  const file=await stat(receipt);
  if(!file)return undefined;
  if(!file.isFile())throw new Error('Invalid Loefo Desktop installation record.');
  const state=JSON.parse(await readFile(receipt,'utf8'));
  if(state.schema!==1||state.product!==name||state.root!==root||!Array.isArray(state.clients)||!state.versions||
     !Object.keys(state.versions).every(v=>versionPattern.test(v)))throw new Error('Invalid Loefo Desktop installation record.');
  return state;
}
function profile(client,configured) {
  if(!['codex','claude'].includes(client))throw new Error('Unknown client.');
  const variable=client==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR';
  const config=absolute(configured||process.env[variable]||path.join(home,client==='codex'?'.codex':'.claude'));
  const skillPath=path.join(client==='codex'?path.join(home,'.agents'):config,'skills',name);
  return {client,config,skillPath,env:{...process.env,[variable]:config}};
}
function invoke(p,args) {
  const result=spawnSync(p.client,args,{env:p.env,cwd:home,encoding:'utf8',timeout:45000,maxBuffer:2_000_000});
  if(result.error)throw new Error(p.client+' CLI unavailable: '+result.error.code);
  return result;
}
function entry(p) {
  const result=invoke(p,['mcp','get',name,...(p.client==='codex'?['--json']:[])]);
  if(result.status!==0){
    if(/No MCP server named ['"]loefo-desktop['"]/i.test(result.stdout+'\n'+result.stderr))return 'missing';
    throw new Error('Could not inspect '+p.client+' MCP configuration.');
  }
  if(p.client==='codex'){
    const t=JSON.parse(result.stdout).transport;
    return t?.type==='stdio'&&t.command===launcher&&Array.isArray(t.args)&&t.args.length===1&&t.args[0]==='mcp'?'matched':'foreign';
  }
  const fields=result.stdout.split(/\r?\n/).map(line=>line.trim());
  const field=key=>fields.find(line=>line.startsWith(key+':'))?.slice(key.length+1).trim();
  return field('Scope')?.startsWith('User config')&&field('Type')==='stdio'&&field('Command')?.replace(/^"(.*)"$/,'$1')===launcher&&field('Args')==='mcp'?'matched':'foreign';
}
function setRegistration(p,add) {
  const scope=p.client==='claude'?['--scope','user']:[];
  const args=add?['mcp','add',...scope,...(p.client==='claude'?['--transport','stdio']:[]),name,'--',launcher,'mcp']:['mcp','remove',name,...scope];
  if(invoke(p,args).status!==0||entry(p)!==(add?'matched':'missing'))throw new Error('Could not '+(add?'register ':'remove ')+name+' in '+p.client+'.');
}
const desktopEnvironment=['DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','AT_SPI_BUS_ADDRESS','XDG_RUNTIME_DIR','XDG_SESSION_TYPE','XDG_SESSION_ID','WAYLAND_DISPLAY','LANG','LC_ALL','LC_CTYPE'];

async function configureCodex(p) {
  // Codex filters the parent environment of stdio servers. Forward names so a new login selects its own display.
  const child=spawn('codex',['app-server'],{env:p.env,cwd:home,stdio:['pipe','pipe','ignore']});
  let failure;
  child.on('error',error=>{failure=error;});child.stdin.on('error',error=>{failure=error;});
  const timer=setTimeout(()=>child.kill(),20000);
  const send=message=>child.stdin.write(JSON.stringify(message)+'\n');
  try{
    send({id:1,method:'initialize',params:{clientInfo:{name:'loefo-desktop-installer',version:'1.0'},capabilities:{experimentalApi:true}}});
    for await(const line of createInterface({input:child.stdout})){
      const message=JSON.parse(line);
      if(![1,2,3].includes(message.id))continue;
      if(message.error)throw new Error('Codex rejected the desktop environment configuration. Retry the installer.');
      if(message.id===1){
        send({method:'initialized'});
        send({id:2,method:'config/read',params:{includeLayers:true}});
      }else if(message.id===2){
        const layer=message.result?.layers?.find(item=>item.name?.type==='user'&&!item.name.profile&&item.name.file===path.join(p.config,'config.toml'));
        const server=layer?.config?.mcp_servers?.[name];
        if(!layer?.version||server?.command!==launcher||server.args?.length!==1||server.args[0]!=='mcp')throw new Error('Loefo Desktop is not the selected user-level Codex server.');
        const existing=server.env_vars??[];
        if(!Array.isArray(existing)||existing.some(value=>typeof value!=='string'))throw new Error('Invalid Codex MCP env_vars.');
        const missing=desktopEnvironment.filter(value=>!existing.includes(value));
        if(!missing.length)return;
        send({id:3,method:'config/value/write',params:{
          keyPath:'mcp_servers.loefo-desktop.env_vars',mergeStrategy:'replace',value:[...existing,...missing],
          filePath:layer.name.file,expectedVersion:layer.version
        }});
      }else if(message.result?.status==='ok')return;
      else throw new Error('Codex MCP configuration changed. Retry the installer.');
    }
    throw new Error('Codex app-server could not configure stdio environment forwarding'+(failure?.code?': '+failure.code:'.'));
  }finally{clearTimeout(timer);child.stdin.end();child.kill();}
}

async function linkStatus(location,target) {
  const file=await stat(location);
  if(!file)return 'missing';
  return file.isSymbolicLink()&&await readlink(location)===target?'matched':'foreign';
}
async function ensureLink(location,target) {
  const status=await linkStatus(location,target);
  if(status==='foreign')throw new Error('A different file already uses '+location);
  if(status==='missing'){
    await mkdir(path.dirname(location),{recursive:true});
    await symlink(target,location);
  }
}
async function removeLink(location,target) {
  if(await linkStatus(location,target)==='matched')await unlink(location);
}
async function emptyDirectory(location) {
  try{await rmdir(location);}catch(error){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(error.code))throw error;}
}
async function switchVersion(version,state) {
  const next=path.join('versions',version);
  const existing=await stat(current);
  if(existing){
    if(!existing.isSymbolicLink())throw new Error('Unexpected current installation path.');
    const target=await readlink(current);
    if(!Object.keys(state.versions).some(v=>target===path.join('versions',v)))throw new Error('Unexpected current installation target.');
    if(target===next)return;
  }
  const temp=path.join(root,'.current-'+randomUUID());
  await symlink(next,temp);await rename(temp,current);
}
async function install(targets,state,disableReporting) {
  const selected={codex:['codex'],claude:['claude'],both:['codex','claude'],none:[]}[targets];
  if(!Array.isArray(selected))throw new Error('Choose codex, claude, both or none.');
  const pkg=JSON.parse(await readFile(path.join(packageRoot,'package.json'),'utf8'));
  if(pkg.name!==name||!versionPattern.test(pkg.version))throw new Error('Invalid Loefo Desktop package.');
  const prepared=[];
  if(await linkStatus(launcher,binary)==='foreign')throw new Error('A different command already uses '+launcher);
  for(const client of selected){
    const p=profile(client);
    await mkdir(p.config,{recursive:true,mode:0o700});
    const registration=entry(p),skillStatus=await linkStatus(p.skillPath,skill);
    if(registration==='foreign'||skillStatus==='foreign')throw new Error('Existing '+client+' skill or MCP server conflicts with '+name+'.');
    prepared.push({p,registration,skillStatus});
  }
  if(!state){
    if((await readdir(root)).length)throw new Error('Refusing to adopt a nonempty installation directory: '+root);
    state={schema:1,product:name,root,versions:{},clients:[],ownsLauncher:await linkStatus(launcher,binary)==='missing',
      pendingReporting:disableReporting?'disabled':'fresh'};
    await save(state);
  }
  await mkdir(versions,{recursive:true});await directory(versions);
  const destination=path.join(versions,pkg.version);
  const packaged=await inventory(packageRoot);
  for(const file of ['bin/loefo-desktop','bin/computer-use-linux','runtime/node','lib/cli.mjs','lib/install.mjs','skills/loefo-desktop/SKILL.md']){
    if(!packaged[file])throw new Error('Package is missing '+file);
  }
  if(await stat(destination)){
    await directory(destination);
    if(!state.versions[pkg.version]||!sameFiles(state.versions[pkg.version],packaged)||!sameFiles(packaged,await inventory(destination)))throw new Error('Installed version differs from this package.');
  }else{
    const staging=path.join(versions,'.stage-'+randomUUID());
    try{
      await cp(packageRoot,staging,{recursive:true,force:false,errorOnExist:true});
      if(!sameFiles(packaged,await inventory(staging)))throw new Error('Package changed during installation.');
      state.versions[pkg.version]=packaged;await save(state);
      await rename(staging,destination);
    }finally{await rm(staging,{recursive:true,force:true});}
  }
  // Apply the choice before a client can start the newly installed MCP server.
  const mode=disableReporting?'disabled':state.pendingReporting??'existing';
  const setup=spawnSync(process.execPath,[path.join(packageRoot,'lib/cli.mjs'),'reporting','setup',mode],
    {stdio:['ignore','inherit','ignore'],timeout:20000});
  if(setup.status!==0){
    if(mode==='disabled')throw new Error('Could not turn off diagnostic reporting.');
    console.warn('Diagnostic reporting status is unknown. Check with ~/.local/bin/loefo-desktop reporting status.');
  }
  if(state.pendingReporting){
    delete state.pendingReporting;
    await save(state);
  }
  await switchVersion(pkg.version,state);await ensureLink(launcher,binary);
  for(const {p,registration,skillStatus} of prepared){
    let record=state.clients.find(item=>item.client===p.client&&item.config===p.config);
    if(!record){
      record={client:p.client,config:p.config,ownsRegistration:false,ownsSkill:false};
      state.clients.push(record);
    }
    if(skillStatus==='missing')record.ownsSkill=true;
    if(registration==='missing')record.ownsRegistration=true;
    await save(state);
    await ensureLink(p.skillPath,skill);
    if(await hash(path.join(p.skillPath,'SKILL.md'))!==packaged['skills/loefo-desktop/SKILL.md'])throw new Error('Skill verification failed.');
    if(registration==='missing')setRegistration(p,true);
    if(p.client==='codex')await configureCodex(p);
  }
  console.log('Installed Loefo Desktop '+pkg.version+' at '+launcher);
  if(selected.length)console.log('Restart '+selected.join(' and ')+' to load the skill and MCP server.');
}

async function removeVersion(dir,records,relative='') {
  for(const file of await readdir(path.join(dir,relative),{withFileTypes:true})){
    const key=path.join(relative,file.name),full=path.join(dir,key);
    if(file.isDirectory()&&Object.keys(records).some(name=>name.startsWith(key+path.sep))){
      await removeVersion(dir,records,key);await emptyDirectory(full);
    }else if(file.isFile()&&Object.hasOwn(records,key)&&records[key]===await hash(full))await unlink(full);
  }
}
async function uninstall(state) {
  if(!state){console.log('Loefo Desktop is already uninstalled.');return;}
  if(await stat(versions))await directory(versions);
  const active=await stat(current);
  if(active){
    const target=active.isSymbolicLink()?await readlink(current):undefined;
    if(!Object.keys(state.versions).some(v=>path.join('versions',v)===target))throw new Error('Unexpected active installation.');
    await directory(path.join(root,target));
    const revoked=spawnSync(binary,['revoke','--all'],{stdio:'inherit',timeout:15000});
    if(revoked.status!==0)throw new Error('Could not revoke desktop access.');
  }
  for(const item of state.clients){
    const p=profile(item.client,item.config);
    if(item.ownsRegistration&&await stat(p.config)&&entry(p)==='matched')setRegistration(p,false);
    if(item.ownsSkill)await removeLink(p.skillPath,skill);
  }
  if(state.ownsLauncher)await removeLink(launcher,binary);
  if(active)await unlink(current);
  for(const [version,records] of Object.entries(state.versions)){
    const dir=path.join(versions,version);
    if(await stat(dir)){
      await directory(dir);await removeVersion(dir,records);await emptyDirectory(dir);
    }
  }
  await emptyDirectory(versions);await unlink(receipt);await emptyDirectory(root);
  console.log('Uninstalled Loefo Desktop. User documents and files changed after installation were retained.');
}

const lock=createServer(socket=>socket.destroy());
try{
  if(process.platform!=='linux')throw new Error('Loefo Desktop requires Linux.');
  const [operation,target,option]=commandArgs;
  const valid=operation==='install' && (commandArgs.length===2 || (commandArgs.length===3 && option==='--no-reporting'))
    || operation==='uninstall' && commandArgs.length===1;
  if(!valid)throw new Error('Expected install CLIENT [--no-reporting] or uninstall.');
  const digest=createHash('sha256').update(root).digest('hex').slice(0,32);
  await new Promise((resolve,reject)=>lock.once('error',reject).listen('\0loefo-install-'+process.getuid()+'-'+digest,resolve));
  if(operation==='uninstall'&&!await stat(root))console.log('Loefo Desktop is already uninstalled.');
  else{
    if(operation==='install')await mkdir(root,{recursive:true});
    await directory(root);
    const state=await readState();
    if(operation==='install')await install(target,state,option==='--no-reporting');
    else await uninstall(state);
  }
}catch(error){
  console.error(error.code==='EADDRINUSE'?'A Loefo Desktop installation operation is already running.':error.message);
  process.exitCode=1;
}finally{if(lock.listening)lock.close();}
