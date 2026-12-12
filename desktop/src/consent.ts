import {createHash, randomUUID} from 'node:crypto';
import {constants, watch, type FSWatcher} from 'node:fs';
import {lstat, mkdir, open, readFile, readdir, rename, rm} from 'node:fs/promises';
import path from 'node:path';

export type Access = 'allowed' | 'paused' | 'revoked';
export interface Grant {access: Access; epoch: string}
export interface InputReceipt {
  completedSteps: number;
  uncertainStep?: number;
  postObservation: 'not_attempted' | 'observed' | 'unavailable';
}
const absent: Grant = {access: 'revoked', epoch: ''};

function runtimeRoots(uid:number) { return ['/run/user/'+uid, '/tmp']; }

async function privateDirectory(directory:string, uid:number) {
  const stat=await lstat(directory);
  if (!stat.isDirectory() || stat.uid!==uid || (stat.mode & 0o077)) throw new DesktopError('private_runtime_directory_required');
}

export async function revokeAll() {
  if(process.platform!=='linux') throw new DesktopError('linux_required');
  const uid=process.getuid!();
  for(const root of runtimeRoots(uid)) {
    const directory=path.join(root,'loefo-desktop-'+uid);
    try { await privateDirectory(directory,uid); }
    catch(error) { if ((error as NodeJS.ErrnoException).code==='ENOENT') continue; throw error; }
    for (const entry of await readdir(directory)) {
      if (/^[a-f0-9]{40}\.json$/.test(entry)) await rm(path.join(directory,entry),{force:true});
    }
  }
}

export class DesktopError extends Error {
  constructor(public readonly code: string, public readonly details?: InputReceipt) { super(code); }
}

export function x11Available(env = process.env, platform = process.platform) {
  if (platform !== 'linux') return 'linux_required';
  if (env.XDG_SESSION_TYPE === 'wayland' || (!env.XDG_SESSION_TYPE && env.WAYLAND_DISPLAY)) return 'wayland_not_supported';
  if (!env.DISPLAY) return 'x11_display_missing';
  return undefined;
}

export class Consent {
  private constructor(private directory: string, private filename: string, readonly lease: string) {}

  static async open() {
    const unsupported = x11Available();
    if (unsupported) throw new DesktopError(unsupported);
    const uid = process.getuid!();
    const [loginRuntime,fallback]=runtimeRoots(uid);
    const runtime=await privateDirectory(loginRuntime,uid).then(()=>loginRuntime,()=>fallback);
    const directory = path.join(runtime, 'loefo-desktop-' + uid);
    await mkdir(directory, {mode: 0o700}).catch(error => { if (error.code !== 'EEXIST') throw error; });
    await privateDirectory(directory,uid);

    const display = process.env.DISPLAY!.replace(/\.0$/, '');
    const socketMatch = /^(?:unix)?:(\d+)$/.exec(display);
    const socket = socketMatch ? await lstat('/tmp/.X11-unix/X' + socketMatch[1]).catch(() => undefined) : undefined;
    const boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
    const session = createHash('sha256').update(JSON.stringify([uid, boot, display, socket?.ino, socket?.ctimeMs, process.env.XDG_SESSION_ID || ''])).digest('hex').slice(0, 40);
    return new Consent(directory, session + '.json', '\0loefo-desktop-' + session);
  }

  async read(): Promise<Grant> {
    const handle = await open(path.join(this.directory, this.filename), constants.O_RDONLY | constants.O_NOFOLLOW)
      .catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (!handle) return absent;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.uid !== process.getuid!() || (stat.mode & 0o077) || stat.size > 256) throw new DesktopError('invalid_consent');
      const value = JSON.parse(await handle.readFile('utf8'));
      if (!['allowed','paused','revoked'].includes(value.access) || typeof value.epoch !== 'string' || value.epoch.length !== 36) throw new DesktopError('invalid_consent');
      return {access: value.access, epoch: value.epoch};
    } finally { await handle.close(); }
  }

  async set(access: Access) {
    const grant: Grant = {access, epoch: randomUUID()};
    const target = path.join(this.directory, this.filename);
    const temporary = target + '.' + grant.epoch;
    const file = await open(temporary, 'wx', 0o600);
    try {
      try { await file.writeFile(JSON.stringify(grant)); } finally { await file.close(); }
      await rename(temporary, target);
    } finally { await rm(temporary, {force:true}); }
    return grant;
  }

  subscribe(onChange: () => void): FSWatcher {
    const watcher = watch(this.directory, (_event, file) => { if (!file || file === this.filename) onChange(); });
    watcher.on('error', onChange);
    return watcher;
  }
}
