import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const files = [
  'AGENTS.md', 'README.md', 'assets/readme-banner.svg', 'scripts/store-assets.mjs',
  'docs/background-execution.md', 'docs/background-reliability.md', 'docs/capabilities.md',
  'docs/capability-matrix.md', 'docs/decision-runtime.md', 'docs/distribution.md',
  'docs/file-attachments.md', 'docs/password-changes.md', 'docs/privacy.md',
  'docs/technical-reference.md', 'docs/updates.md', 'docs/publishing/code-signing-policy.md',
  'docs/publishing/privacy-declaration.md',
];
for (const name of await readdir(path.join(root, 'src/extension'), { recursive: true })) {
  if (/\.(ts|html|css)$/.test(name)) files.push('src/extension/' + name.split(path.sep).join('/'));
}

// Each exception identifies an existing upgrade contract or an attributed historical result.
const legacyUrl = /https:\/\/github\.com\/halatao\/tabora-browser\b/g;
const allowed = new Map([
  ['README.md', [
    legacyUrl, /new name for Tabora Browser\./g, /only `tabora\.exe`/g,
    /^\| Tabora \+ (Jev 1\.13\.0|Codex SDK gpt-6-luna) \|/gm, /Tabora was faster in this run\./g,
  ]],
  ['docs/privacy.md', [/Effective 4 November 2026 · Tabora 0\.6\.3/g]],
  ['docs/distribution.md', [
    /`tabora\.exe`/g, /C:\\permanent\\tabora-browser/g, /%LOCALAPPDATA%\\Programs\\TaboraBrowser/g,
    /`TABORA_\*`/g,
  ]],
  ['docs/technical-reference.md', [legacyUrl, /Tabora \+ Jev 1\.13\.0/g, /and Tabora \+\r?\nCodex SDK/g, /%LOCALAPPDATA%\\TaboraBrowser/g]],
  ['docs/updates.md', [/`taboraNotice: update_available`/g]],
  ['src/extension/file-actions.ts', [/\b__tabora(?:FileTransfer|Sensor)\b/g]],
  ['src/extension/frame-access.ts', [/\b__taboraOperation\b/g]],
  ['src/extension/v2-session.ts', [/\b__taboraOperation\b/g]],
  ['src/extension/sensor.ts', [/\b__tabora(?:SiteAbort|FrameListener|Sensor|Operation)\b/g, /\btaboraFrameGeometry\b/g]],
]);

for (const file of files) {
  let content = await readFile(path.join(root, file), 'utf8');
  for (const exception of allowed.get(file) ?? []) content = content.replace(exception, '');
  if (/tabora/i.test(content)) throw Error('Unclassified legacy reference in ' + file);
}
await access(path.join(root, 'assets/loefo-icon-concept.png'));
if ((await readdir(path.join(root, 'assets'))).some(name => /tabora/i.test(name))) {
  throw Error('Legacy filename in assets');
}
console.log('Browser branding checked in ' + files.length + ' source and documentation files.');
