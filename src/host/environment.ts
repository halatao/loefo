/** Preserve settings in previously approved client registrations. */
export function setting(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env['LOEFO_' + name] ?? env['TABORA_' + name];
}
