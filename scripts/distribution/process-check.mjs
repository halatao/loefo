import {execFileSync} from 'node:child_process';
import path from 'node:path';

export function directoryIsIdle(scriptVersion, directory, excludedPid = 0) {
  const executable = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = path.join(scriptVersion, 'scripts/distribution/process-check.ps1');
  // The checked version can still contain the original PowerShell helper.
  const env = {
    ...process.env,
    LOEFO_PROCESS_DIRECTORY: directory, TABORA_PROCESS_DIRECTORY: directory,
    LOEFO_PROCESS_EXCLUDE: String(excludedPid), TABORA_PROCESS_EXCLUDE: String(excludedPid),
  };
  const result = execFileSync(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { windowsHide: true, encoding: 'utf8', env });
  return result.trim() === 'idle';
}
