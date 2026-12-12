import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,writeFile,readFile,readlink,lstat,copyFile,chmod,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const exec=promisify(execFile),source=fileURLToPath(new URL('../',import.meta.url));
const fakeClient=`import fs from 'node:fs';
const [client,...args]=process.argv.slice(2),file=process.env.MOCK_DIR+'/'+client+'.json';
let config={};
if(fs.existsSync(file))config=JSON.parse(fs.readFileSync(file,'utf8'));
if(client==='codex'&&args[0]==='app-server'){
  const readline=await import('node:readline');
  for await(const line of readline.createInterface({input:process.stdin})){
    const q=JSON.parse(line);if(!q.id)continue;
    let result={};
    if(q.method==='config/read')result={layers:[{name:{type:'user',file:process.env.CODEX_HOME+'/config.toml'},version:'abc',config:{mcp_servers:{'loefo-desktop':{command:config.command,args:['mcp'],env_vars:config.envVars}}}}]};
    if(q.method==='config/value/write'){
      if(q.params.keyPath!=='mcp_servers.loefo-desktop.env_vars'||q.params.expectedVersion!=='abc')throw Error('wrong edit');
      config.envVars=q.params.value;fs.writeFileSync(file,JSON.stringify(config));result={status:'ok'};
    }
    console.log(JSON.stringify({id:q.id,result}));
  }
}else if(args[1]==='get'){
  if(!config.command){console.error("No MCP server named 'loefo-desktop' found");process.exit(1);}
  if(client==='codex')console.log(JSON.stringify({enabled:true,transport:{type:'stdio',command:config.command,args:['mcp'],env:{CUSTOM:'preserved'}}}));
  else console.log('Scope: User config\\nType: stdio\\nCommand: '+config.command+'\\nArgs: mcp');
}else if(args[1]==='remove'){
  if(client==='claude'&&!args.includes('user'))throw Error('wrong scope');
  delete config.command;delete config.envVars;fs.writeFileSync(file,JSON.stringify(config));
}else if(args[1]==='add'){
  if(process.env.FAIL_ADD===client)process.exit(2);
  if(config.command)throw Error('existing registration overwritten');
  if(client==='claude'&&!args.includes('user'))throw Error('wrong scope');
  const index=args.indexOf('--');if(args[index+2]!=='mcp')throw Error('wrong args');
  config.command=args[index+1];fs.writeFileSync(file,JSON.stringify(config));
}else throw Error('unexpected CLI call');
`;
async function executable(file,body){
  await writeFile(file,body);await chmod(file,0o755);
}
async function makeFixture(){
  const dir=await mkdtemp(path.join(os.tmpdir(),'loefo-install-'));
  const home=path.join(dir,'Account Name'),pkg=path.join(dir,'release'),mock=path.join(dir,'tools');
  await Promise.all([home,mock,...['bin','runtime','lib','skills/loefo-desktop'].map(d=>path.join(pkg,d))].map(d=>mkdir(d,{recursive:true})));
  const env={...process.env,HOME:home,XDG_DATA_HOME:path.join(home,'data'),CODEX_HOME:path.join(home,'custom-codex'),CLAUDE_CONFIG_DIR:path.join(home,'custom-claude'),PATH:mock+':'+process.env.PATH,MOCK_DIR:mock,TEST_NODE:process.execPath};
  await writeFile(path.join(pkg,'package.json'),JSON.stringify({name:'loefo-desktop',version:'0.6.7',type:'module'}));
  await writeFile(path.join(pkg,'lib/cli.mjs'),`import {appendFileSync} from 'node:fs';
    const [command,action,mode]=process.argv.slice(2);
    if(command!=='reporting'||action!=='setup')throw Error('Unexpected installer command');
    if(process.env.FAIL_REPORTING)process.exit(1);
    appendFileSync(process.env.MOCK_DIR+'/reporting',mode+'\\n');`);
  await copyFile(path.join(source,'install.mjs'),path.join(pkg,'lib/install.mjs'));
  await copyFile(path.join(source,'install.sh'),path.join(pkg,'install.sh'));await chmod(path.join(pkg,'install.sh'),0o755);
  await executable(path.join(pkg,'runtime/node'),'#!/bin/sh\nexec "$TEST_NODE" "$@"\n');
  await executable(path.join(pkg,'bin/computer-use-linux'),'#!/bin/sh\nexit 0\n');
  await executable(path.join(pkg,'bin/loefo-desktop'),'#!/bin/sh\nset -eu\nif [ "$1" = revoke ]; then printf revoked > "$HOME/revoked"; exit 0; fi\nbase=$(dirname "$(dirname "$(readlink -f "$0")")")\nexec "$TEST_NODE" "$base/lib/install.mjs" uninstall\n');
  await writeFile(path.join(pkg,'skills/loefo-desktop/SKILL.md'),'---\nname: loefo-desktop\ndescription: Desktop access\n---\n');
  await writeFile(path.join(mock,'client.mjs'),fakeClient);
  for(const name of ['codex','claude'])await executable(path.join(mock,name),'#!/bin/sh\nexec "$TEST_NODE" "$MOCK_DIR/client.mjs" '+name+' "$@"\n');
  const command=path.join(home,'.local/bin/loefo-desktop'),root=path.join(env.XDG_DATA_HOME,'loefo-desktop');
  return {dir,home,pkg,env,mock,command,root,install:(clients,extra={},...options)=>exec(path.join(pkg,'install.sh'),[clients,...options],{env:{...env,...extra}}),uninstall:()=>exec(command,['uninstall'],{env})};
}

test('Linux installs both clients, upgrades in place and preserves unrelated files and settings',{skip:process.platform!=='linux'},async()=>{
  const t=await makeFixture();
  try{
    await t.install('both');
    const codex=path.join(t.home,'.agents/skills/loefo-desktop');
    const claude=path.join(t.env.CLAUDE_CONFIG_DIR,'skills/loefo-desktop');
    for(const dir of [codex,claude])assert.match(await readFile(path.join(dir,'SKILL.md'),'utf8'),/name: loefo-desktop/);
    const config=path.join(t.mock,'codex.json');await writeFile(config,JSON.stringify({command:t.command,preference:'keep',envVars:['PRESERVE_ME']}));
    await t.install('both');assert.equal(JSON.parse(await readFile(config)).preference,'keep');assert.deepEqual(JSON.parse(await readFile(config)).envVars.slice(0,2),['PRESERVE_ME','DISPLAY']);
    await writeFile(path.join(t.pkg,'package.json'),JSON.stringify({name:'loefo-desktop',version:'0.6.8',type:'module'}));
    await t.install('both');assert.equal(await readlink(path.join(t.root,'current')),'versions/0.6.8');
    assert.equal(await readFile(path.join(t.mock,'reporting'),'utf8'),'fresh\nexisting\nexisting\n');
    const document=path.join(t.root,'versions/0.6.7/user-notes.txt');await writeFile(document,'user notes');
    const edited=path.join(t.root,'versions/0.6.7/lib/cli.mjs');await writeFile(edited,'local edits');
    await t.uninstall();assert.equal(await readFile(path.join(t.home,'revoked'),'utf8'),'revoked');
    assert.equal(await readFile(document,'utf8'),'user notes');assert.equal(await readFile(edited,'utf8'),'local edits');
    assert.deepEqual(JSON.parse(await readFile(config)),{preference:'keep'});
    for(const file of [t.command,codex,claude])await assert.rejects(lstat(file),{code:'ENOENT'});
  }finally{await rm(t.dir,{recursive:true,force:true});}
});
test('Linux applies an opt-out before registration and keeps it when retrying the first install',{skip:process.platform!=='linux'},async()=>{
  const t=await makeFixture();
  try{
    await assert.rejects(t.install('codex',{},'--no-reportin'),/Usage/);
    await assert.rejects(t.install('codex',{},'--no-reporting','--no-reporting'),/Usage/);
    await assert.rejects(t.install('codex',{FAIL_ADD:'codex'},'--no-reporting'),/Could not register/);
    await t.install('codex');
    assert.equal(await readFile(path.join(t.mock,'reporting'),'utf8'),'disabled\nexisting\n');
    await t.uninstall();
  }finally{await rm(t.dir,{recursive:true,force:true});}
});
test('Linux warns on unknown reporting status but refuses a failed explicit opt-out',{skip:process.platform!=='linux'},async()=>{
  const t=await makeFixture();
  try{
    const {stderr}=await t.install('none',{FAIL_REPORTING:'1'});
    assert.match(stderr,/reporting status is unknown/);
    await assert.rejects(t.install('none',{FAIL_REPORTING:'1'},'--no-reporting'),/Could not turn off/);
    await t.install('none');
    assert.equal(await readFile(path.join(t.mock,'reporting'),'utf8'),'existing\n');
    await t.uninstall();
  }finally{await rm(t.dir,{recursive:true,force:true});}
});
test('Linux permits client-free install and retries a partially registered client',{skip:process.platform!=='linux'},async()=>{
  const t=await makeFixture();
  try{
    await rm(path.join(t.mock,'codex'));await t.install('none');
    await assert.rejects(lstat(path.join(t.home,'.agents/skills/loefo-desktop')),{code:'ENOENT'});
    await assert.rejects(t.install('claude',{FAIL_ADD:'claude'}),/Could not register/);
    await t.install('claude');await t.uninstall();
    await assert.rejects(lstat(t.root),{code:'ENOENT'});
  }finally{await rm(t.dir,{recursive:true,force:true});}
});
test('Linux preserves foreign client registrations, skill directories and launchers',{skip:process.platform!=='linux'},async()=>{
  const t=await makeFixture();
  try{
    const config=path.join(t.mock,'codex.json');await writeFile(config,JSON.stringify({command:'/usr/bin/other'}));
    await assert.rejects(t.install('codex'),/conflicts/);assert.equal(JSON.parse(await readFile(config)).command,'/usr/bin/other');
    await rm(config);const destination=path.join(t.home,'.agents/skills/loefo-desktop');await mkdir(destination,{recursive:true});
    await assert.rejects(t.install('codex'),/conflicts/);assert((await lstat(destination)).isDirectory());
    await mkdir(path.dirname(t.command),{recursive:true});await writeFile(t.command,'unrelated');await assert.rejects(t.install('none'),/different command/);
    assert.equal(await readFile(t.command,'utf8'),'unrelated');
  }finally{await rm(t.dir,{recursive:true,force:true});}
});
