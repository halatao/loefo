import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {access, lstat, readFile, readlink} from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {cwd: root, encoding: 'utf8'}).split('\0').filter(Boolean);

// Each exception identifies an existing upgrade contract or an attributed historical result.
const legacyUrl = /https:\/\/github\.com\/halatao\/tabora-browser\b/g;
const allowed = new Map([
  ['README.md', [
    /new name for Tabora Browser\./g, /only `tabora\.exe`/g,
    /^\| Tabora \+ (Jev 1\.13\.0|Codex SDK gpt-6-luna) \|/gm, /Tabora was faster in this run\./g,
  ]],
  ['docs/privacy.md', [/Effective 4 November 2026 · Tabora 0\.6\.3/g]],
  ['docs/distribution.md', [
    /`tabora\.exe`/g, /C:\\permanent\\tabora-browser/g, /%LOCALAPPDATA%\\Programs\\TaboraBrowser/g,
    /`TABORA_\*`/g,
  ]],
  ['docs/technical-reference.md', [/Tabora \+ Jev 1\.13\.0/g, /and Tabora \+\r?\nCodex SDK/g, /%LOCALAPPDATA%\\TaboraBrowser/g]],
  ['docs/updates.md', [/`taboraNotice: update_available`/g]],
  ['src/extension/file-actions.ts', [/\b__tabora(?:FileTransfer|Sensor)\b/g]],
  ['src/extension/frame-access.ts', [/\b__taboraOperation\b/g]],
  ['src/extension/v2-session.ts', [/\b__taboraOperation\b/g]],
  ['src/extension/sensor.ts', [/\b__tabora(?:SiteAbort|FrameListener|Sensor|Operation)\b/g, /\btaboraFrameGeometry\b/g]],
]);

function allow(paths, ...patterns) {
  for (const file of paths.split(/\s+/).filter(Boolean)) allowed.set(file, [...(allowed.get(file) ?? []), ...patterns]);
}

// Profile registration, install records and launcher aliases survive in place across an upgrade.
allow(`installer/loefo.iss scripts/distribution/resolve-install.ps1 scripts/state-directory.mjs scripts/install-host.ps1
       scripts/close-managed.ps1 tests/setup.test.mjs`, /\bTaboraBrowser\b/g);
allow(`scripts/doctor.mjs scripts/distribution/register.ps1 scripts/distribution/resolve-install.ps1 scripts/uninstall-host.ps1
       scripts/install-host.ps1 src/shared.ts tests/native-test-host.mjs tests/native-test-host.test.ts tests/update-extension-browser.mjs`,
      /\bcom\.tabora\.browser\b/g);
allow(`installer/loefo.iss scripts/distribution/installation.mjs scripts/distribution/register.ps1 scripts/package.mjs
       src/host/update-worker.ts tests/distribution.test.ts tests/native-test-host.test.ts tests/package-smoke.mjs
       tests/package-update.mjs tests/setup-registration-fixture.ps1 tests/store-distribution.test.ts`, /\btabora\.exe\b/g);
allow(`scripts/cli.mjs scripts/distribution/client-registration.ps1 scripts/distribution/installation.mjs
       scripts/distribution/resolve-install.ps1 tests/distribution.test.ts tests/package-update.mjs
       tests/setup-registration-fixture.ps1 tests/store-distribution.test.ts tests/update-extension-browser.mjs`, /\btabora-browser\b/g);

// Bridge releases, installed update notices and existing IPC / encryption keys.
allow(`.github/workflows/release.yml scripts/distribution/release.mjs tests/distribution.test.ts tests/release-manifest.test.ts`,
      /halatao\/tabora-browser\b/g, /'tabora'/g);
allow('src/host/mcp.ts tests/mcp-update.mjs', /\btaboraNotice\b/g);
allow('src/host/vault.ts', /\btabora-browser-vault:v/g);
allow('src/host/broker-client.ts', /\btabora-browser-\$/g);
allow('scripts/setup-lib.mjs', /\btabora-managed-\$/g);
allow(`tests/capabilities-browser.mjs tests/capture-guard-browser.mjs tests/editor-browser.mjs
       tests/hover-visibility-browser.mjs tests/overlay-scroll-browser.mjs`, /\b__taboraOperation\b/g);
allow('tests/files-browser.mjs', /\b__taboraFileTransfer\b/g);

// Compatibility reads and paired exports for processes from earlier versions. Fixture assignments use LOEFO.
allow(`scripts/browser.mjs scripts/build.mjs scripts/cli.mjs scripts/close-managed.ps1 scripts/distribution/Launcher.cs
       scripts/install-host.ps1 scripts/setup.ps1 scripts/state-directory.mjs src/host/installation-updates.ts tests/setup.test.mjs`, /\bTABORA_STATE_DIR\b/g);
allow('scripts/browser.mjs', /\bTABORA_(?:BROWSER_NAME|MANAGED_PROFILE)\b/g);
allow(`scripts/cli.mjs scripts/distribution/Launcher.cs scripts/distribution/installation.mjs scripts/distribution/register.ps1
       src/host/installation-updates.ts tests/native-test-host.mjs`, /\bTABORA_INSTALL_ROOT\b/g);
allow('scripts/build.mjs scripts/setup.ps1 src/host/file-roots.ts tests/artifacts.test.ts tests/setup-registration-fixture.ps1', /\bTABORA_FILE_ROOTS(?:_B64)?\b/g);
allow('scripts/distribution/installation.mjs scripts/distribution/register.ps1 tests/setup-registration-fixture.ps1', /\bTABORA_MIGRATE_FROM\b/g);
allow('scripts/distribution/installation.mjs scripts/distribution/register.ps1', /\bTABORA_PREFLIGHT_EXTENSION_(?:ID|CHANNEL)\b/g);
allow('scripts/distribution/installation.mjs scripts/distribution/resolve-install.ps1', /\bTABORA_REQUESTED_INSTALL_ROOT\b/g);
allow('scripts/distribution/installation.mjs scripts/distribution/resolve-state.ps1', /\bTABORA_PHYSICAL_INPUT\b/g);
allow('scripts/distribution/process-check.mjs scripts/distribution/process-check.ps1', /\bTABORA_PROCESS_(?:DIRECTORY|EXCLUDE)\b/g);
allow('src/host/environment.ts', /env\['TABORA_'\s*\+ name\]/g);
allow('scripts/distribution/register.ps1', /\(LOEFO\|TABORA\)/g);
allow('src/host/mcp.ts tests/setup-registration-fixture.ps1', /\bTABORA_UPDATE_CHECK\b/g);
allow('.github/workflows/release.yml scripts/package.mjs scripts/release-manifest.mjs',
      /\bTABORA_(?:RELEASE_(?:CHANNEL|TRUST|SEQUENCE|PRIVATE_KEY)|AUTHENTICODE_(?:PFX|PASSWORD))\b/g);
allow('tests/background-browser.mjs', /process\.env\.TABORA_BACKGROUND_(?:IDLE_MS|HEADFUL|REPETITIONS|PAIRS)\b/g);
allow('tests/capabilities-browser.mjs tests/files-browser.mjs', /process\.env\.TABORA_BENCH_PYTHON\b/g);
allow('tests/package-update.mjs tests/package-smoke.mjs', /process\.env\.TABORA_KEEP_PACKAGE_TEST_STATE\b/g);

// Published evidence and keys read by the corresponding historical report.
allow('LICENSE', /Copyright \(c\) 2026 Tabora Browser contributors/g);
allow('docs/benchmarks/summarize.mjs', /tabora: overlap/g);
allow('tests/benchmark-summary.test.mjs', /exploratory_overlap\.tabora\[/g);
allow('docs/benchmarks/README.md', /Tabora \+ (?:Jev|Codex)|Tabora MCP median|Tabora SDK\/Jev|Tabora's installed|\| Tabora \/ (?:Jev|Codex)/g);
allow('docs/publishing/store-submission.md', /\| (?:Product|Publisher display name) \| Tabora Browser \|/g, legacyUrl);
const archived = new Set([
  'docs/background-reliability-plan-2026-10-22.md', 'docs/background-validation-2026-11-03.md',
  'docs/distribution-and-auto-update-plan-2026-11-03.md', 'docs/distribution-validation-2026-11-04.md',
  'docs/publishing/signing-readiness.md', 'docs/benchmarks/webarena-development.md', 'docs/benchmarks/webarena-full-run.md',
  'docs/benchmarks/controller-migration-2026-10-04.md', 'docs/benchmarks/webarena-full-draft-2026-10-04.json',
  'docs/benchmarks/webarena-preflight-2026-10-04.json', 'docs/benchmarks/webarena-smoke-2026-10-04.json',
]);
for (const name of ['acceptance', 'acceptance-repeat', 'chrome-comparison', 'chrome-reference-rerun', 'internet']) {
  for (const ext of ['json', 'md']) archived.add('docs/benchmarks/' + name + '-2026-10-04.' + ext);
}
// The migration guide is the index of retired identities and this checker necessarily spells their names.
const helper = 'scripts/distribution/manual-upgrade.mjs';
// The digest is part of the manual signed-upgrade instructions for original installations.
const helperHash = createHash('sha256').update(await readFile(path.join(root, helper))).digest('hex');
if (helperHash !== 'a268b076c72a0e7bf3ebbc7b48ac8aa736e4892c156e01bb563db8ac6daa4487') throw Error('Published upgrade helper changed');
const referenceLists = new Set(['docs/browser-rename.md', 'scripts/check-browser-brand.mjs', helper]);
let textFiles = 0;
const errors = [];
for (const file of files) {
  const fullPath = path.join(root, file);
  const stat = await lstat(fullPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (!stat) continue;
  if (/tabora/i.test(file)) errors.push('Legacy filename: ' + file);
  const bytes = stat.isSymbolicLink() ? Buffer.from(await readlink(fullPath)) : await readFile(fullPath);
  if (bytes.includes(0)) continue;
  textFiles++;
  if (archived.has(file) || referenceLists.has(file)) continue;
  let content = bytes.toString('utf8');
  for (const exception of allowed.get(file) ?? []) content = content.replace(exception, '');
  const match = content.match(/[^\s'"`]*tabora[^\s'"`]*/i);
  if (match) errors.push('Unclassified legacy reference in ' + file + ': ' + match[0]);
}
if (errors.length) throw Error(errors.join('\n'));
await access(path.join(root, 'assets/loefo-icon-concept.png'));
console.log('Browser branding checked across ' + files.length + ' paths and ' + textFiles + ' text files.');
