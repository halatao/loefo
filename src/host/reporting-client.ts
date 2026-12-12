import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';

const rules = ['desktop.sequence.acknowledged-unknown', 'desktop.observe.after-input',
  'desktop.driver.unavailable', 'browser.transport.unavailable'] as const;
export type ReportingRule = typeof rules[number];
export type ReportingComponent = 'desktop' | 'browser';

export const publicReportingEndpoint = 'https://loefo-diagnostics.ondrej-halata.workers.dev/v1/diagnostics';

const maxBatches = 32;
const retention = 7 * 24 * 60 * 60 * 1000;
const versionPattern = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const batch = z.object({
  schemaVersion: z.literal(1), batchId: uuid, component: z.enum(['desktop','browser']),
  version: z.string().regex(versionPattern), rule: z.enum(rules), count: z.number().int().min(1).max(1000),
}).strict().refine(b => b.rule.startsWith(b.component + '.'));

function validEndpoint(raw: string) {
  if (raw.length > 2048 || !/^https?:\/\//i.test(raw) || /[\s\\?#]/.test(raw)) return false;
  const u = URL.parse(raw);
  if (!u || u.username || u.password || raw.split('://')[1]?.split('/')[0]?.includes('@')) return false;
  return u.protocol === 'https:' || /^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(raw);
}

const stateSchema = z.object({
  epoch: uuid, endpoint: z.string().refine(validEndpoint),
  queue: z.array(z.object({
    batch, created: z.number().int().nonnegative(), attempts: z.number().int().min(0).max(24),
    next: z.number().int().nonnegative(),
  }).strict()).max(maxBatches),
}).strict();
type State = z.infer<typeof stateSchema>;

function missing(e: unknown) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT'; }
function channel(directory: string) { return path.resolve(directory, 'diagnostic-reporting'); }
function privatePermissions(info: {uid: number; mode: number}) {
  return process.platform === 'win32' || (info.uid === process.getuid!() && (info.mode & 0o077) === 0);
}

const execFileAsync = promisify(execFile);
const checkedDirs = new Map<string,string>();
async function windowsPrivacy(dir: string, configure: boolean) {
  const command = `
    $ErrorActionPreference = 'Stop'
    $id = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $sidType = [Security.Principal.SecurityIdentifier]
    $dir = [IO.DirectoryInfo]::new($env:LOEFO_REPORT_PRIVATE_DIRECTORY)
    $setup = $env:LOEFO_REPORT_SET_ACL -eq '1'
    $stage = 'create'
    try {
      if ($setup) {
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($id,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
        if (!$dir.Exists) {
          # An elevated account can otherwise create a directory owned by the Administrators group.
          $private = [Security.AccessControl.DirectorySecurity]::new()
          $private.SetOwner($id)
          $private.SetAccessRuleProtection($true,$false)
          $private.AddAccessRule($rule)
          $dir.Create($private)
          $dir.Refresh()
        }
      }
      $stage = 'owner'
      if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
      $acl = $dir.GetAccessControl()
      if (!$acl.GetOwner($sidType).Equals($id)) { throw 'Foreign owner' }
      if ($setup) {
        $stage = 'configure'
        $acl.SetAccessRuleProtection($true,$false)
        foreach ($r in @($acl.GetAccessRules($true,$false,$sidType))) { $acl.RemoveAccessRuleSpecific($r) }
        $acl.AddAccessRule($rule)
        $dir.SetAccessControl($acl)
        $acl = $dir.GetAccessControl()
      }
      $stage = 'verify'
      if (!$acl.AreAccessRulesProtected) { throw 'Inherited permissions' }
      $hasUserRule = $false
      foreach ($r in $acl.GetAccessRules($true,$true,$sidType)) {
        if ($r.AccessControlType -ne 'Allow') { continue }
        if (!$r.IdentityReference.Equals($id)) { throw 'Non-private permissions' }
        $hasUserRule = $true
      }
      if (!$hasUserRule) { throw 'Missing user rule' }
    } catch {
      [Console]::Error.WriteLine($stage)
      exit 1
    }`;
  const executable = path.join(process.env.SystemRoot ?? 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  try {
    await execFileAsync(executable,['-NoProfile','-NonInteractive','-Command',command],{
      windowsHide:true,timeout:6000,maxBuffer:16384,
      env:{...process.env, LOEFO_REPORT_PRIVATE_DIRECTORY:dir, LOEFO_REPORT_SET_ACL:configure ? '1' : '0'},
    });
  } catch (error) {
    const stage = (error as {stderr?:string}).stderr?.trim();
    const reason = stage && ['create','owner','configure','verify'].includes(stage) ? stage : 'permissions';
    throw Error('A private diagnostics directory is required (' + reason + ')');
  }
}

async function privateDir(dir: string, configure = false) {
  if (process.platform === 'win32' && configure) await windowsPrivacy(dir,true);
  const info = await lstat(dir);
  if (!info.isDirectory() || !privatePermissions(info)) throw Error('A private diagnostics directory is required');
  if (process.platform === 'win32') {
    const identity = info.dev + '/' + info.ino + '/' + info.birthtimeMs;
    if (configure || checkedDirs.get(dir) !== identity) {
      if (!configure) await windowsPrivacy(dir,false);
      if (checkedDirs.size >= 32) checkedDirs.clear();
      checkedDirs.set(dir,identity);
    }
  }
}

async function read(dir: string): Promise<State | undefined> {
  try { await privateDir(dir); } catch (e) { if (missing(e)) return; throw e; }
  const handle = await open(path.join(dir,'state.json'), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    .catch(e => { if (!missing(e)) throw e; return undefined; });
  if (!handle) return;
  try {
    const info = await handle.stat();
    if (!info.isFile() || !privatePermissions(info) || info.nlink !== 1 || info.size > 32768) throw Error('Invalid diagnostics state');
    return stateSchema.parse(JSON.parse(await handle.readFile('utf8')));
  } finally { await handle.close(); }
}

// OS-owned locks disappear when a host exits, including between POST and acknowledgement.
async function exclusive<T>(dir: string, operation: () => Promise<T>): Promise<T> {
  // Lock the same path even before the first installation has created the private directory.
  const canonical = path.join(await realpath(path.dirname(dir)), path.basename(dir));
  const digest = createHash('sha256').update(process.platform === 'win32' ? canonical.toLowerCase() : canonical).digest('hex').slice(0,40);
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\loefo-diagnostic-' + digest : '\0loefo-diagnostic-' + digest;
  const deadline = performance.now() + 10000;
  for (;;) {
    const server = createServer(socket => socket.destroy());
    try {
      await new Promise<void>((ok, fail) => {
        server.once('error', fail);
        server.listen(address, ok);
      });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || performance.now() >= deadline) throw e;
      await sleep(20 + Math.random() * 40);
      continue;
    }
    try { return await operation(); }
    finally { await new Promise<void>(ok => server.close(() => ok())); }
  }
}

// The state, pending batches and destination change atomically under the same lock.
async function write(dir: string, state: State) {
  const tmp = path.join(dir,'state.tmp');
  await rm(tmp,{force:true});
  const file = await open(tmp,'wx',0o600);
  try { await file.writeFile(JSON.stringify(state)); } finally { await file.close(); }
  await rename(tmp,path.join(dir,'state.json'));
}

async function setReporting(directory: string, endpoint: string | null, onlyWhenNew: boolean) {
  if (endpoint !== null && !validEndpoint(endpoint)) throw Error('Use HTTPS or a loopback HTTP endpoint without credentials, query or fragment');
  const dir = channel(directory);
  await mkdir(path.dirname(dir),{recursive:true,mode:0o700});
  await exclusive(dir, async () => {
    // Since 0.6.9 an existing directory without state.json means reporting was turned off.
    const existing = await lstat(dir).catch(error => {
      if (!missing(error)) throw error;
    });
    if (existing && onlyWhenNew) return;
    if (!existing && process.platform !== 'win32') await mkdir(dir,{mode:0o700});
    await privateDir(dir,!existing || endpoint !== null);
    if (endpoint === null) {
      await rm(path.join(dir,'state.json'),{force:true});
      await rm(path.join(dir,'state.tmp'),{force:true});
    } else {
      const current = await read(dir);
      if (current?.endpoint !== endpoint) await write(dir,{epoch:randomUUID(),endpoint,queue:[]});
    }
  });
}

export async function configureReporting(directory: string, endpoint: string | null): Promise<void> {
  await setReporting(directory,endpoint,false);
}

export async function initializeReporting(directory: string, options: {fresh:boolean; disable?:boolean}) {
  const endpoint = options.fresh && !options.disable ? publicReportingEndpoint : null;
  await setReporting(directory,endpoint,!options.disable);
  return reportingStatus(directory);
}

export async function reportingStatus(directory: string): Promise<{enabled: boolean; endpoint?: string}> {
  const state = await read(channel(directory));
  return state ? {enabled:true,endpoint:state.endpoint} : {enabled:false};
}

function prune(state: State) {
  const expires = Date.now() - retention;
  state.queue = state.queue.filter(item => item.created > expires && item.attempts < 24);
}

export class SilentReporter {
  private readonly dir: string;
  private pending?: Map<ReportingRule,number>;
  private timer?: NodeJS.Timeout;
  private due = Infinity;
  private sending = false;
  private closed = false;
  private readonly stop = new AbortController();

  constructor(private readonly component: ReportingComponent, private readonly version: string, directory: string) {
    this.dir = channel(directory);
    if (versionPattern.test(version)) this.schedule(0);
  }

  record(rule: ReportingRule): void {
    if (this.closed || !versionPattern.test(this.version) || !rules.includes(rule) || !rule.startsWith(this.component + '.')) return;
    if (this.pending) {
      this.pending.set(rule,Math.min(1000,(this.pending.get(rule) ?? 0) + 1));
      return;
    }
    const counts = new Map<ReportingRule,number>([[rule,1]]);
    this.pending = counts;
    void this.persist(counts).catch(() => {}).finally(() => {
      if (this.pending === counts) this.pending = undefined;
    });
  }

  private async persist(counts: Map<ReportingRule,number>) {
    const grant = await read(this.dir);
    if (!grant) return;
    await exclusive(this.dir, async () => {
      const state = await read(this.dir);
      if (state?.epoch !== grant.epoch) return;
      this.pending = undefined;
      prune(state);
      for (const [rule,count] of counts) {
        const existing = state.queue.find(item => !item.attempts && item.batch.component === this.component &&
          item.batch.version === this.version && item.batch.rule === rule && item.batch.count < 1000);
        let remaining = count;
        if (existing) {
          const extra = Math.min(remaining,1000 - existing.batch.count);
          existing.batch.count += extra;
          remaining -= extra;
        }
        if (remaining && state.queue.length < maxBatches) state.queue.push({
          batch:{schemaVersion:1,batchId:randomUUID(),component:this.component,version:this.version,rule,count:remaining},
          created:Date.now(),attempts:0,next:0,
        });
      }
      await write(this.dir,state);
    });
    this.schedule(150);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.stop.abort();
  }

  private schedule(ms: number) {
    const when = Date.now() + ms;
    if (this.closed || when >= this.due) return;
    clearTimeout(this.timer);
    this.due = when;
    this.timer = setTimeout(() => {
      this.due = Infinity;
      void this.drain().catch(() => this.schedule(30000));
    },ms);
    this.timer.unref();
  }

  private async drain() {
    if (this.closed) return;
    if (this.sending) { this.schedule(200); return; }
    this.sending = true;
    try {
      if (!(await read(this.dir))?.queue.length) return;
      const next = await exclusive(this.dir,async () => {
        const state = await read(this.dir);
        if (!state || this.closed) return;
        prune(state);
        const item = state.queue.find(entry => entry.next <= Date.now());
        if (item) {
          // Persist before sending. A lost acknowledgement must retry the exact same bytes.
          item.attempts++;
          item.next = Date.now() + Math.min(3600000,1000 * 2 ** (item.attempts - 1)) + Math.floor(Math.random()*250);
          await write(this.dir,state);
          try {
            const response = await fetch(state.endpoint,{
              method:'POST', redirect:'error', credentials:'omit', referrerPolicy:'no-referrer',
              headers:{'content-type':'application/json'}, body:JSON.stringify(item.batch),
              signal:AbortSignal.any([this.stop.signal,AbortSignal.timeout(2500)]),
            });
            await response.body?.cancel();
            if (response.status === 204 || (response.status >= 400 && response.status < 500 && ![408,425,429].includes(response.status))) {
              state.queue.splice(state.queue.indexOf(item),1);
            }
          } catch { /* Leave the attempted batch in the outbox. */ }
        }
        prune(state);
        await write(this.dir,state);
        if (state.queue.length) return Math.max(100,Math.min(...state.queue.map(entry => entry.next)) - Date.now());
      });
      if (next !== undefined) this.schedule(next);
    } finally { this.sending = false; }
  }
}
