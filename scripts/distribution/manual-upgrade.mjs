import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createPublicKey,verify} from 'node:crypto';
import {readFile,mkdir} from 'node:fs/promises';

const releaseUrl=/^(https:\/\/github\.com\/halatao\/(?:loefo|tabora-browser))\/releases\/tag\/((preview-)?v(\d+\.\d+\.\d+))$/;

export async function stageUpgrade(root,releasePage,staging,{allowPreview=false,request=fetch}={}){
  if(!root||!staging)throw new Error('installation_and_fresh_staging_directory_required');
  const match=releaseUrl.exec(releasePage);
  if(!match)throw new Error('expected_official_release_tag_url');
  const [,repo,tag,preview,version]=match;
  root=path.resolve(root);
  const config=JSON.parse(await readFile(path.join(root,'installation.json'),'utf8'));
  if(config.schema!==1||!['tabora-browser','loefo'].includes(config.product)||!/^\d+\.\d+\.\d+-[a-f0-9]{16}$/.test(config.current))throw new Error('invalid_installation');
  const active=path.join(root,'versions',config.current);
  const trustedModule=name=>import(pathToFileURL(path.join(active,'scripts/distribution',name)).href);
  const {installation,validatePayload}=await trustedModule('installation.mjs');
  const installed=await installation(root);
  if(installed.config.current!==config.current)throw new Error('installation_changed_retry');
  const channel=preview?'preview':'stable';
  if(preview&&installed.config.channel!=='preview'&&!allowPreview)throw new Error('preview_requires_explicit_opt_in');
  const {compare,download}=await trustedModule('release.mjs');
  const {extract}=await trustedModule('archive.mjs');
  const build=JSON.parse(await readFile(path.join(active,'dist/build-info.json'),'utf8'));
  const trust=JSON.parse(await readFile(path.join(active,'release-trust.json'),'utf8'));
  const base=repo+'/releases/download/'+tag+'/';
  const [bytes,signature]=await Promise.all([
    download(base+'release-manifest.json',undefined,{maximum:65536,request}),
    download(base+'release-manifest.sig',undefined,{maximum:256,request})
  ]);
  if(trust.schema!==1||!Array.isArray(trust.keys)||!trust.keys.some(key=>{
    const publicKey=createPublicKey(key.publicKey);
    return publicKey.asymmetricKeyType==='ed25519'&&verify(null,bytes,publicKey,signature);
  }))throw new Error('release_signature_invalid');
  const manifest=JSON.parse(bytes.toString('utf8')),now=Date.now();
  if(manifest.schema!==1||manifest.version!==version||manifest.releaseId!==tag||manifest.channel!==channel||
     manifest.platform!=='win32'||manifest.arch!=='x64'||manifest.minUpdater!==1||manifest.contractVersion!==build.contractVersion||
     manifest.extensionId!==config.extensionId)throw new Error('release_incompatible');
  if(!Number.isSafeInteger(manifest.sequence)||manifest.sequence<=config.sequence||compare(version,build.version)<=0)throw new Error('release_replay_or_downgrade');
  const issued=Date.parse(manifest.issuedAt),expires=Date.parse(manifest.expiresAt);
  if(!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now+300000||expires<=now||expires<=issued)throw new Error('release_metadata_expired');
  const payloads=manifest.artifacts.filter(item=>item.kind==='payload');
  const artifact=payloads[0],prefix=repo.endsWith('/loefo')?'loefo':'tabora';
  const name=prefix+'-'+version+'-windows-x64.zip';
  if(payloads.length!==1||artifact.name!==name||artifact.url!==base+name||!Number.isSafeInteger(artifact.size)||
     artifact.size<1||artifact.size>1500000000||!/^[a-f0-9]{64}$/.test(artifact.sha256))throw new Error('invalid_release_artifact');
  staging=path.resolve(staging);
  for(const directory of [root,config.stateDir]){
    const relative=path.relative(directory,staging);
    if(relative===''||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep)))throw new Error('staging_overlaps_installation');
  }
  await mkdir(staging);
  const archive=path.join(staging,name),payload=path.join(staging,'payload');
  await download(artifact.url,archive,{maximum:artifact.size,size:artifact.size,sha256:artifact.sha256,request});
  await extract(archive,payload);
  const verified=await validatePayload(payload);
  if(verified.info.version!==version||verified.extensionId!==config.extensionId||verified.channel!==channel)throw new Error('release_payload_mismatch');
  return {payload,version,channel,existingChannel:config.channel??'stable',existingPolicy:config.policy};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [root,releasePage,staging,...flags]=process.argv.slice(2);
  try{
    if(flags.some(flag=>flag!=='--allow-preview'))throw new Error('unknown_flag');
    console.log(JSON.stringify(await stageUpgrade(root,releasePage,staging,{allowPreview:flags.includes('--allow-preview')})));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
