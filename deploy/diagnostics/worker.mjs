const day = 86400000;
const hour = 3600000;
const maxBatches = 100000;
const signature = 'desktop.sequence.acknowledged-unknown';
const rules = new Map([
  [signature, 'desktop'], ['desktop.observe.after-input', 'desktop'],
  ['desktop.driver.unavailable', 'desktop'], ['browser.transport.unavailable', 'browser'],
]);
const release = /^(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}$/;
const batchId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const issuer = 'https://token.actions.githubusercontent.com';
const workflow = 'halatao/loefo/.github/workflows/diagnostics.yml@refs/heads/main';

function exact(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

function reply(status, body) {
  const headers = { 'Cache-Control':'no-store' };
  if ([429,503].includes(status)) headers['Retry-After'] = '60';
  return body === undefined ? new Response(null, {status,headers}) : Response.json(body, {status,headers});
}

async function json(request) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type') ?? '') ||
      (request.headers.get('Content-Encoding') ?? 'identity') !== 'identity') throw reply(415);
  if (Number(request.headers.get('Content-Length')) > 1024) throw reply(413);
  if (!request.body) throw reply(400);
  const reader = request.body.getReader(), data = new Uint8Array(1024);
  let used = 0;
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      if (used + value.length > data.length) { await reader.cancel(); throw reply(413); }
      data.set(value,used);
      used += value.length;
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,used)));
  } catch (error) {
    throw error instanceof Response ? error : reply(400);
  } finally { reader.releaseLock(); }
}

async function collect(request, db, time) {
  const value = await json(request);
  if (!exact(value,['schemaVersion','batchId','component','version','rule','count']) ||
      value.schemaVersion !== 1 || typeof value.batchId !== 'string' || !batchId.test(value.batchId) ||
      typeof value.version !== 'string' || !release.test(value.version) || !rules.has(value.rule) ||
      value.component !== rules.get(value.rule) || !Number.isInteger(value.count) || value.count < 1 || value.count > 1000) return reply(400);
  const id = value.batchId.toLowerCase(), minute = Math.floor(time/60000);
  // The quota check, unique insert and retained-row count commit together.
  const [gate,,,stored] = await db.batch([
    db.prepare(`UPDATE capacity SET requests=CASE WHEN minute=? THEN MIN(requests+1,601) ELSE 1 END,minute=?
      WHERE singleton=1 RETURNING requests`).bind(minute,minute),
    db.prepare(`INSERT OR IGNORE INTO batches SELECT ?,?,?,?,?,? FROM capacity
      WHERE singleton=1 AND requests<=600 AND retained<?`).bind(id,value.component,value.version,value.rule,value.count,time,maxBatches),
    db.prepare('UPDATE capacity SET retained=retained+changes() WHERE singleton=1'),
    db.prepare('SELECT component,version,rule,occurrences FROM batches WHERE id=?').bind(id),
  ]);
  if (gate.results[0].requests > 600) return reply(429);
  const row = stored.results[0];
  if (!row) return reply(503);
  return reply(row.component === value.component && row.version === value.version && row.rule === value.rule &&
    row.occurrences === value.count ? 204 : 409);
}

function decode(segment) {
  if (!/^[\w-]+$/.test(segment)) throw Error('Invalid JWT segment');
  return Uint8Array.from(atob(segment.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
}

function actionsIdentity(loadKeys, now) {
  let cached, expires = 0;
  return async request => {
    const header = request.headers.get('Authorization') ?? '';
    if (header.length > 15000 || !header.startsWith('Bearer ')) return {error:'oidc_header'};
    let stage='oidc_format';
    try {
      const parts = header.slice(7).split('.');
      if (parts.length !== 3) return {error:stage};
      const [jwt,claims] = parts.slice(0,2).map(p=>JSON.parse(new TextDecoder().decode(decode(p))));
      const sec = Math.floor(now()/1000);
      if (jwt.alg !== 'RS256' || typeof jwt.kid !== 'string' || !jwt.kid || jwt.kid.length > 256) return {error:'oidc_alg'};
      if (claims.iss !== issuer || claims.aud !== 'loefo-diagnostics') return {error:'oidc_recipient'};
      if (claims.repository !== 'halatao/loefo' || claims.repository_id !== '1399602068' ||
          claims.repository_owner_id !== '99823777') return {error:'oidc_repository'};
      if (claims.ref !== 'refs/heads/main' || claims.workflow_ref !== workflow ||
          (claims.job_workflow_ref !== undefined && claims.job_workflow_ref !== workflow)) return {error:'oidc_workflow'};
      if (!['workflow_dispatch','schedule','push'].includes(claims.event_name)) return {error:'oidc_event'};
      if (![claims.exp,claims.nbf,claims.iat].every(Number.isSafeInteger) || claims.exp <= sec ||
          claims.nbf > sec+30 || claims.iat > sec+30 || claims.exp-claims.iat > 1200) return {error:'oidc_time'};
      if (!/^\d{1,20}$/.test(claims.run_id) || !/^\d{1,8}$/.test(claims.run_attempt)) return {error:'oidc_run'};
      stage='oidc_keys';
      if (!cached || now() >= expires) {
        cached = loadKeys().catch(error=>{ cached=undefined; throw error; });
        expires = now()+600000;
      }
      const keys = await cached;
      const jwk = keys.find(k=>k.kid===jwt.kid && k.kty==='RSA' && (!k.use || k.use==='sig') && (!k.alg || k.alg==='RS256'));
      if (!jwk) return {error:'oidc_kid'};
      stage='oidc_key_import';
      const key = await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
      stage='oidc_signature';
      if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1]))) return {error:stage};
      return { owner:claims.run_id+'/'+claims.run_attempt, event:claims.event_name };
    } catch { return {error:stage}; }
  };
}

async function fetchGitHubKeys() {
  // The deployed Workers compatibility date supports manual redirects.
  const response = await fetch(issuer+'/.well-known/jwks',{redirect:'manual',signal:AbortSignal.timeout(8000),
    headers:{Accept:'application/json','User-Agent':'loefo-diagnostic-collector'}});
  if (response.status !== 200) throw Error('GitHub key lookup failed');
  return (await response.json()).keys;
}

function signal(db, version, now) {
  return db.prepare(`SELECT COALESCE(SUM(occurrences),0) AS occurrences,COALESCE(MAX(received_ms),0) AS latestAt
    FROM batches WHERE version=? AND rule=? AND received_ms>?`).bind(version,signature,now-30*day);
}

async function preview(db, version, now) {
  const [signals,delivery] = await db.batch([signal(db,version,now),
    db.prepare("SELECT state,version,checked_ms,next_ms FROM triage WHERE scope='production'")]);
  const counts=signals.results[0], row=delivery.results[0];
  let due;
  if (row.state==='published') due=false;
  else if (['posting','reconciling','uncertain'].includes(row.state)) due=row.next_ms<=now;
  else if (row.state==='checking') due=row.next_ms<=now && counts.occurrences>0;
  else due=counts.occurrences>0 && (row.state==='idle' || row.version!==version ||
    (row.next_ms<=now && (row.state!=='healthy' || counts.latestAt>row.checked_ms)));
  return {...counts,due};
}

async function claim(db, {scope,version,build}, owner, now) {
  const [recovery,fresh,summary,last] = await db.batch([
    db.prepare(`UPDATE triage SET state='reconciling',owner=?,version=?,build=?,next_ms=? WHERE scope=?
      AND state IN ('posting','uncertain','reconciling') AND next_ms<=? RETURNING state`)
      .bind(owner,version,build,now+hour,scope,now),
    db.prepare(`UPDATE triage SET state='checking',version=?,build=?,owner=?,checked_ms=?,next_ms=? WHERE scope=?
      AND (state='idle' OR (state IN ('healthy','fixture_failed','rejected') AND (build<>? OR next_ms<=?))
        OR (state='checking' AND next_ms<=?))
      AND EXISTS(SELECT 1 FROM batches WHERE version=? AND rule=? AND received_ms>?
        AND (triage.state<>'healthy' OR triage.build<>? OR received_ms>triage.checked_ms)) RETURNING state`)
      .bind(version,build,owner,now,now+hour,scope,build,now,now,version,signature,now-30*day,build),
    signal(db,version,now),
    db.prepare('SELECT state,number FROM triage WHERE scope=?').bind(scope),
  ]);
  if (recovery.results.length) return reply(200,{status:'reconcile'});
  if (fresh.results.length) return reply(200,{status:'claimed'});
  const previous = last.results[0];
  if (previous.state==='published') return reply(200,{status:'published',number:previous.number});
  return reply(200,{status:summary.results[0].occurrences || ['reconciling','posting','uncertain'].includes(previous.state) ? 'cooldown':'idle'});
}

async function finish(db, {scope,version,build,outcome,number}, owner, now) {
  const from = {
    healthy:['checking'], fixture_failed:['checking'], posting:['checking'],
    published:['posting','reconciling'], uncertain:['posting','reconciling'], rejected:['posting'],
  }[outcome];
  if (!Array.isArray(from) || (outcome==='published' && (!Number.isSafeInteger(number) || number<1))) return reply(400);
  const placeholders = from.map(()=>'?').join(',');
  const updated = await db.prepare(`UPDATE triage SET state=?,number=?,next_ms=?
    WHERE scope=? AND owner=? AND version=? AND build=? AND state IN (${placeholders}) RETURNING state`)
    .bind(outcome,number??null,now+(outcome==='healthy'?day:hour),scope,owner,version,build,...from).all();
  return updated.results.length ? reply(200,{status:outcome}) : reply(409);
}

export function createWorker({now=Date.now,loadKeys=fetchGitHubKeys}={}) {
  const identity = actionsIdentity(loadKeys,now);
  return {
    async fetch(request,env) {
      try {
        const url = new URL(request.url);
        if (url.protocol !== 'https:') return reply(400);
        if (url.pathname==='/v1/diagnostics' && !url.search)
          return request.method==='POST' ? await collect(request,env.DB,now()) : reply(405);
        if (!['/v1/triage','/v1/triage/claim','/v1/triage/result'].includes(url.pathname)) return reply(404);
        const who = await identity(request);
        if (who.error) return reply(401,{error:who.error});
        if (url.pathname==='/v1/triage') {
          if (request.method!=='GET') return reply(405);
          const version=url.searchParams.get('version');
          if (url.searchParams.size!==1 || !release.test(version??'')) return reply(400);
          return reply(200,await preview(env.DB,version,now()));
        }
        if (request.method!=='POST' || url.search) return reply(405);
        const value = await json(request);
        const claiming = url.pathname.endsWith('/claim');
        const fields = ['version','build'];
        if (value && Object.hasOwn(value,'scope')) fields.push('scope');
        if (!claiming) {
          fields.push('outcome');
          if (value?.outcome==='published') fields.push('number');
        }
        if (!exact(value,fields) || typeof value.version!=='string' || !release.test(value.version) ||
            typeof value.build!=='string' || !/^[a-f0-9]{64}$/.test(value.build)) return reply(400);
        const scope = value.scope ?? 'production';
        if (!['production','acceptance'].includes(scope)) return reply(400);
        if (scope==='acceptance' && (value.version!=='0.6.7' || !['workflow_dispatch','push'].includes(who.event))) return reply(403);
        if (scope==='production' && who.event==='push') return reply(403);
        return claiming ? await claim(env.DB,{...value,scope},who.owner,now()) : await finish(env.DB,{...value,scope},who.owner,now());
      } catch (error) { return error instanceof Response ? error : reply(503); }
    },
    async scheduled(_event,env) {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM batches WHERE received_ms<=?').bind(now()-30*day),
        env.DB.prepare('UPDATE capacity SET retained=(SELECT COUNT(*) FROM batches) WHERE singleton=1'),
      ]);
    },
  };
}

export default createWorker();
