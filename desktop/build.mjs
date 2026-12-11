import { build } from 'esbuild';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'dist/desktop');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
await mkdir(output, { recursive: true });
const built = await build({
  absWorkingDir: root,
  entryPoints: ['desktop/src/cli.ts'],
  outfile: path.join(output, 'cli.mjs'),
  platform: 'node',
  target: 'node22',
  format: 'esm',
  bundle: true,
  metafile: true,
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  define: { __LOEFO_DESKTOP_VERSION__: JSON.stringify(pkg.version) },
});

// Ship the notices for the code included by the bundler, including nested dependencies.
const packages = new Set();
for (const input of Object.keys(built.metafile.inputs)) {
  const match = input.replaceAll('\\', '/').match(/^(.*\bnode_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (match) packages.add(match[1]);
}
const notices = [];
for (const directory of [...packages].sort()) {
  const metadata = JSON.parse(await readFile(path.join(root, directory, 'package.json'), 'utf8'));
  const files = (await readdir(path.join(root, directory), { withFileTypes: true }))
    .filter(entry => entry.isFile() && /^(?:licen[cs]e|copying|notice)(?:$|[.-])/i.test(entry.name));
  if (!files.length) throw Error('Missing license for bundled package ' + metadata.name);
  notices.push(metadata.name + ' ' + metadata.version);
  for (const file of files) notices.push(await readFile(path.join(root, directory, file.name), 'utf8'));
}
await writeFile(path.join(output, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n'));
console.log('Built Loefo Desktop ' + pkg.version + ' with notices for ' + packages.size + ' packages.');
