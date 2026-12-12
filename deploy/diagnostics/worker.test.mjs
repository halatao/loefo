import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {generateKeyPairSync, randomUUID, sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createWorker} from './worker.mjs';

const schema = await readFile(new URL('./schema.sql',import.meta.url),'utf8');
const {privateKey,publicKey} = generateKeyPairSync('rsa',{modulusLength:2048});
const jwk = {...publicKey.export({format:'jwk'}),kid:'local-test',use:'sig'};
const version='0.6.7', build='1'.repeat(64), origin='https://collector.example';

function fixture(t, testKeySet=true) {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(schema);
  t.after(()=>sqlite.close());
  function prepare(sql,args=[]) {
    const statement=sqlite.prepare(sql);
    return {
      bind: (...values)=>prepare(sql,values),
      all: ()=>({results:statement.all(...args)}),
      first: ()=>statement.get(...args),
    };
  }
  const env={DB:{prepare, batch(statements) {
    sqlite.exec('BEGIN');
    try {const result=statements.map(s=>s.all());sqlite.exec('COMMIT');return result;}
    catch(error){sqlite.exec('ROLLBACK');throw error;}
  }}};
  let time=Date.now();
  const worker=createWorker({now:()=>time,...(testKeySet?{loadKeys:async()=>[jwk]}:{})});
  const call = (path, body, token) => worker.fetch(new Request(origin+path,{
    method:body===undefined?'GET':'POST',
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:JSON.stringify(body),
  }),env);
  function token(extra={}) {
    const now=Math.floor(time/1000);
    const claims={iss:'https://token.actions.githubusercontent.com',aud:'loefo-diagnostics',nbf:now-5,iat:now,exp:now+300,
      repository:'halatao/loefo',repository_id:'1399602068',repository_owner_id:'99823777',ref:'refs/heads/main',
      workflow_ref:'halatao/loefo/.github/workflows/diagnostics.yml@refs/heads/main',
      run_id:'1',run_attempt:'1',event_name:'workflow_dispatch',...extra};
    const segments=[{alg:'RS256',kid:jwk.kid},claims].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
    return segments+'.'+sign('RSA-SHA256',Buffer.from(segments),privateKey).toString('base64url');
  }
  return {call,token,sqlite,advance:ms=>{time+=ms;},sweep:()=>worker.scheduled(null,env)};
}

function batch() {
  return {schemaVersion:1,batchId:randomUUID(),component:'desktop',rule:'desktop.sequence.acknowledged-unknown',version,count:1};
}

test('batch storage accepts a retry, rejects conflicts, and prunes derived capacity with expired reports',async t=>{
  const f=fixture(t), b=batch();
  const post=body=>f.call('/v1/diagnostics',body).then(r=>r.status);
  assert.equal(await post({...b,url:'private'}),400);
  assert.equal(await post({...b,schemaVersion:9}),400);
  assert.equal(await post(b),204);
  assert.equal(await post(b),204);
  assert.equal(await post({...b,count:2}),409);
  assert.equal(f.sqlite.prepare('SELECT retained FROM capacity').get().retained,1);
  f.advance(31*86400000);
  await f.sweep();
  assert.equal(f.sqlite.prepare('SELECT retained FROM capacity').get().retained,0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM batches').get().n,0);
});

test('triage rejects unsigned, expired and foreign GitHub workflows and production push mutations',async t=>{
  const f=fixture(t), query='/v1/triage?version='+version;
  assert.equal((await f.call(query)).status,401);
  for (const claims of [{repository_id:'1'},{repository_owner_id:'1'},{ref:'refs/heads/test'},
    {workflow_ref:'halatao/loefo/.github/workflows/other.yml@refs/heads/main'},{event_name:'pull_request'},
    {aud:'another audience'},{exp:1}]) {
    assert.equal((await f.call(query,undefined,f.token(claims))).status,401);
  }
  const signed=f.token(), parts=signed.split('.');
  parts[2]=(parts[2][0]==='a'?'b':'a')+parts[2].slice(1);
  assert.equal((await f.call(query,undefined,parts.join('.'))).status,401);
  assert.equal((await f.call('/v1/triage/claim',{version,build},f.token({event_name:'push'}))).status,403);
  assert.equal((await f.call('/v1/triage/claim',{version,build,scope:'acceptance'},f.token({event_name:'schedule'}))).status,403);
  assert.deepEqual(await (await f.call(query,undefined,signed)).json(),{occurrences:0,latestAt:0,due:false});
});

test('GitHub key lookup uses the supported manual redirect mode and accepts only the pinned issuer response',async t=>{
  const f=fixture(t,false);
  let requests=0;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'https://token.actions.githubusercontent.com/.well-known/jwks');
    assert.equal(options.redirect,'manual');
    requests++;
    return requests===1 ? new Response(null,{status:302,headers:{location:'https://example.org/keys'}}) :
      Response.json({keys:[jwk]});
  });
  const path='/v1/triage?version='+version;
  const refused=await f.call(path,undefined,f.token());
  assert.equal(refused.status,401);
  assert.deepEqual(await refused.json(),{error:'oidc_keys'});
  assert.equal((await f.call(path,undefined,f.token())).status,200);
  assert.equal(requests,2);
});

test('acceptance and production are separate; an interrupted POST is reconciled without a second create',async t=>{
  const f=fixture(t);
  const input={build,version,scope:'acceptance'};
  const claim=async (args=input,id='1')=> (await f.call('/v1/triage/claim',args,f.token({run_id:id}))).json();
  const finish=(outcome,id='1',fields={})=> f.call('/v1/triage/result',{...input,outcome,...fields},f.token({run_id:id}));
  assert.deepEqual(await claim(),{status:'idle'});
  assert.equal((await f.call('/v1/diagnostics',batch())).status,204);
  assert.deepEqual(await claim(),{status:'claimed'});
  assert.deepEqual(await claim(input,'2'),{status:'cooldown'});
  assert.equal((await finish('posting','2')).status,409);
  assert.equal((await finish('published','1',{number:7})).status,409);
  assert.equal((await finish('posting')).status,200);
  f.advance(3600001);
  assert.deepEqual(await claim(input,'2'),{status:'reconcile'});
  assert.equal((await finish('posting','2')).status,409);
  assert.equal((await finish('published','2',{number:7})).status,200);
  assert.deepEqual(await claim(),{status:'published',number:7});
  assert.deepEqual(await claim({...input,scope:'production'}),{status:'claimed'});
  const preview=async ()=>(await f.call('/v1/triage?version='+version,undefined,f.token())).json();
  assert.equal((await preview()).due,false);
  assert.equal((await f.call('/v1/triage/result',{version,build,outcome:'posting'},f.token())).status,200);
  f.advance(31*86400000);
  await f.sweep();
  assert.deepEqual(await preview(),{occurrences:0,latestAt:0,due:true});
});
