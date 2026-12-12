import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash,verify} from 'node:crypto';
import {appendFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {lookupDiagnosticIssue,publishDiagnosticIssue} from './publish-diagnostic-issue.mjs';
import {triageDesktopTrace} from './triage-desktop-trace.mjs';

const root=resolve(import.meta.dirname,'..');
const origin='https://loefo-diagnostics.ondrej-halata.workers.dev';
const signature='desktop.sequence.acknowledged-unknown';
const scope=process.env.LOEFO_DIAGNOSTIC_SCOPE;
assert.ok(['production','acceptance'].includes(scope));
const acceptance=scope==='acceptance';
assert.equal(process.env.GITHUB_REPOSITORY,'halatao/loefo');
assert.equal(process.env.GITHUB_REF,'refs/heads/main');
const version=acceptance ? '0.6.7' : JSON.parse(await readFile(join(root,'package.json'),'utf8')).version;
assert.match(version,/^\d+\.\d+\.\d+$/);
const execute=promisify(execFile);
const fixture=join(root,'tests/desktop-integration/diagnostic-reproduction.mjs');
const session=join(root,'tests/desktop-integration/diagnostic-session.sh');
const githubOptions={historicalAcceptance:acceptance};

async function triage(path, data) {
  const oidcUrl=new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  oidcUrl.searchParams.set('audience','loefo-diagnostics');
  const token=await fetch(oidcUrl,{headers:{Authorization:'Bearer '+process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},
    redirect:'error',signal:AbortSignal.timeout(10000)});
  if (!token.ok) throw Error('GitHub OIDC request failed, HTTP '+token.status);
  const {value}=await token.json();
  assert.ok(typeof value==='string' && value.length>20);
  const res=await fetch(origin+path,{
    method:data?'POST':'GET', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{Authorization:'Bearer '+value,'Content-Type':'application/json'},
    body:data && JSON.stringify(data),
  });
  if(!res.ok) {
    let reason='';
    if(res.status===401) {
      const {error}=await res.json().catch(()=>({}));
      if(typeof error==='string' && /^oidc_[a-z_]{1,48}$/.test(error)) reason=' '+error;
      try {
        const [header,claims]=value.split('.').slice(0,2).map(part=>JSON.parse(Buffer.from(part,'base64url')));
        const ref='halatao/loefo/.github/workflows/diagnostics.yml@refs/heads/main';
        const now=Math.floor(Date.now()/1000);
        console.error('GitHub OIDC metadata',JSON.stringify({
          algorithm:header.alg==='RS256',keyIdPresent:typeof header.kid==='string', issuer:claims.iss==='https://token.actions.githubusercontent.com',
          audience:claims.aud==='loefo-diagnostics', repository:claims.repository==='halatao/loefo',
          repositoryId:[typeof claims.repository_id,String(claims.repository_id)==='1399602068'],
          ownerId:[typeof claims.repository_owner_id,String(claims.repository_owner_id)==='99823777'],
          main:claims.ref==='refs/heads/main',workflowRef:[typeof claims.workflow_ref,claims.workflow_ref===ref],
          jobWorkflowRef:[typeof claims.job_workflow_ref,claims.job_workflow_ref===ref],
          eventMatches:claims.event_name===process.env.GITHUB_EVENT_NAME,
          runMatches:claims.run_id===process.env.GITHUB_RUN_ID,attemptMatches:claims.run_attempt===process.env.GITHUB_RUN_ATTEMPT,
          secondsFromNow:[claims.nbf-now,claims.iat-now,claims.exp-now],
        }));
      } catch { /* The collector's bounded error code remains available. */ }
    }
    throw Error('Collector '+path.split('?')[0]+' HTTP '+res.status+reason);
  }
  return res.json();
}

async function asset(url,limit,optional=false) {
  const res=await fetch(url,{signal:AbortSignal.timeout(120000)});
  if(optional && res.status===404) return null;
  if(!res.ok) throw Error('Release asset HTTP '+res.status);
  const chunks=[];
  let bytes=0;
  for await (const chunk of res.body) {
    bytes+=chunk.length;
    if(bytes>limit) throw Error('Release asset exceeds expected size');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,bytes);
}

async function prepare(folder) {
  const release='https://github.com/halatao/loefo/releases/download/';
  let base=release+'v'+version+'/';
  let sums=acceptance ? null : await asset(base+'SHA256SUMS-linux',2048,true);
  if(!sums) {
    base=release+'preview-v'+version+'/';
    sums=await asset(base+'SHA256SUMS-linux',2048);
  }
  const sig=await asset(base+'SHA256SUMS-linux.sig',256);
  const trust=JSON.parse(await readFile(join(root,'release-trust.json'),'utf8'));
  assert.ok(trust.keys.some(key=>verify(null,sums,key.publicKey,sig)), 'Linux release signature mismatch');
  const name='loefo-desktop-'+version+'-linux-x64.tar.gz';
  const digest=sums.toString('utf8').trimEnd().split('  ')[0];
  assert.match(digest,/^[0-9a-f]{64}$/);
  assert.equal(sums.toString('utf8').trimEnd(),digest+'  '+name);
  if(acceptance) assert.equal(digest,'31851ce22fe407eb83866801f49424267bd01229f6636dd68fe2e35ec93d9743');
  const bytes=await asset(base+name,100*1024*1024);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),digest);
  const archive=join(folder,name);
  await writeFile(archive,bytes,{flag:'wx'});
  await execute('tar',['-xzf',archive,'-C',folder]);
  const pkg=join(folder,'loefo-desktop-'+version+'-linux-x64');
  const build=createHash('sha256').update(digest).update(await readFile(fixture)).update(await readFile(session)).digest('hex');
  return {cli:join(pkg,'bin/loefo-desktop'),build};
}

async function reproduce(cli, destination) {
  // Keep the GitHub installation token and the runner's OIDC credentials outside the GUI session.
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['PATH','HOME','USER','LANG','TMPDIR'].includes(k)));
  await execute('bash',[session,cli,fixture,destination],{env,timeout:90000,maxBuffer:65536});
  const result=JSON.parse(await readFile(destination,'utf8'));
  assert.ok(result.dialogOpened && result.requested===2 && result.acknowledged===2);
  const report=triageDesktopTrace(result.events.map(event=>JSON.stringify(event)).join('\n'));
  assert.ok(result.result==='confirmed' ? report.findings.length===1 && report.findings[0].signature===signature :
    result.result==='healthy' && report.findings.length===0);
  return {...result,report};
}

async function reportHistoricalFault(folder,proof) {
  assert.equal(proof.result,'confirmed');
  const {configureReporting,SilentReporter}=await import('../src/host/reporting-client.ts');
  const {DesktopReportSignals}=await import('../desktop/src/reporting.ts');
  const summary=()=>triage('/v1/triage?version='+version);
  const before=await summary();
  const directory=join(folder,'client-state');
  await mkdir(directory,{mode:0o700});
  await configureReporting(directory,origin+'/v1/diagnostics');
  const reporter=new SilentReporter('desktop',version,directory);
  const signals=new DesktopReportSignals(rule=>reporter.record(rule));
  const [,end]=proof.events;
  try {
    const call=signals.begin('desktop_sequence',{steps:[{key:'End'},{key:'Ctrl+Shift+s'}]});
    signals.finish(call,{completedSteps:end.completedSteps,postObservation:end.postObservation,uncertainStep:end.uncertainStep},end.code);
    for(let i=0;i<12;i++) {
      await delay(1500);
      const after=await summary();
      if(after.occurrences>before.occurrences) return;
    }
    throw Error('Historical receipt did not reach the public HTTPS collector');
  } finally { reporter.close(); }
}

async function summary(message) {
  console.log(message);
  if(process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,message+'\n');
}

async function verifyNumber(number) {
  for(let attempt=0;attempt<4;attempt++) {
    if(await lookupDiagnosticIssue({...githubOptions,number})===number) return;
    await delay(500*2**attempt);
  }
  throw Error('Recorded issue '+number+' did not match its bot and marker in GitHub');
}

async function run(folder) {
  const {cli,build}=await prepare(folder);
  const claim={scope,version,build};
  const reserve=()=>triage('/v1/triage/claim',claim);
  const finish=(outcome,number)=>triage('/v1/triage/result',{...claim,outcome,number});
  if(acceptance) {
    await reportHistoricalFault(folder,await reproduce(cli,join(folder,'reported.json')));
    await summary('The signed Desktop 0.6.7 release opened Save As, acknowledged 2/2 steps and returned action_outcome_unknown. The public HTTPS collector accepted the finding.');
  }
  const reserved=await reserve();
  if(reserved.status==='reconcile') {
    const number=await lookupDiagnosticIssue(githubOptions);
    if(!number) { await finish('uncertain'); throw Error('Pending GitHub write still has no verified issue'); }
    await finish('published',number);
    await summary('Recovered https://github.com/halatao/loefo/issues/'+number);
    return;
  }
  if(reserved.status==='published') {
    await verifyNumber(reserved.number);
    const duplicate=await reserve();
    assert.equal(duplicate.status,'published');
    assert.equal(duplicate.number,reserved.number);
    await summary('Verified existing issue and a deduplicated second claim: https://github.com/halatao/loefo/issues/'+reserved.number);
    return;
  }
  if(reserved.status!=='claimed') {
    if(acceptance) throw Error('Acceptance could not obtain a claim: '+reserved.status);
    assert.ok(['cooldown','idle'].includes(reserved.status));
    await summary('No reproduction due ('+reserved.status+').');
    return;
  }
  let verified;
  try { verified=await reproduce(cli,join(folder,'reproduced.json')); }
  catch(error) { await finish('fixture_failed'); throw error; }
  if(verified.result==='healthy') {
    await finish('healthy');
    if(acceptance) throw Error('Historical fault did not reproduce independently');
    await summary('The signed '+version+' release returned a complete dispatch receipt and opened Save As.');
    return;
  }
  await finish('posting');
  let publication;
  try { publication=await publishDiagnosticIssue(verified.report,['--publish','--confirmed-current-build'],githubOptions); }
  catch(error) {
    const unknown=error.message.startsWith('Unknown GitHub create outcome');
    await finish(unknown?'uncertain':'rejected');
    throw error;
  }
  if(publication.status==='rejected') { await finish('rejected'); throw Error('GitHub rejected creation (HTTP '+publication.httpStatus+')'); }
  assert.ok(['created','already_reported'].includes(publication.status));
  await finish('published',publication.number);
  const again=await reserve();
  assert.equal(again.status,'published');
  assert.equal(again.number,publication.number);
  await verifyNumber(publication.number);
  await summary('Verified the GitHub App issue and a deduplicated second claim: https://github.com/halatao/loefo/issues/'+publication.number);
}

if(process.argv[2]==='inspect') {
  const result=await triage('/v1/triage?version='+version);
  assert.ok(Number.isSafeInteger(result.occurrences) && result.occurrences>=0);
  await appendFile(process.env.GITHUB_OUTPUT,'run='+(acceptance || (result.due ?? result.occurrences>0))+'\n');
} else if(process.argv[2]==='run') {
  const folder=await mkdtemp(join(tmpdir(),'loefo-hosted-repro-'));
  try { await run(folder); }
  finally { await rm(folder,{recursive:true,force:true}); }
} else throw Error('Expected inspect or run');
