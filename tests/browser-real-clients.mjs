// Opt-in: runs one live agent task per signed-in CLI. Register this checkout in a test Windows account first.
import './require-source-host.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const exec = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const base = path.join(root, '.test-state');
const tools = [
  'browser_profiles', 'browser_session_create', 'browser_session_open', 'browser_session_attach',
  'browser_state', 'browser_read', 'browser_plan', 'browser_commit', 'browser_session_release',
];

async function findCli(name, npmPackage) {
  // npm on Windows can put only a .cmd shim on PATH. Resolve its bin without sending model input through cmd.exe.
  const { stdout } = await exec('where.exe', [name], { windowsHide: true });
  const paths = stdout.trim().split(/\r?\n/);
  const binary = paths.find(p => p.toLowerCase().endsWith('.exe'));
  if (binary) return [binary];
  const shim = paths.find(p => p.toLowerCase().endsWith('.cmd'));
  if (!shim) throw Error('Could not locate the ' + name + ' CLI');
  const directory = path.join(path.dirname(shim), 'node_modules', npmPackage);
  const { bin } = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
  const entry = path.resolve(directory, typeof bin === 'string' ? bin : bin[name]);
  return entry.toLowerCase().endsWith('.exe') ? [entry] : [process.execPath, entry];
}

const clients = {
  codex: await findCli('codex', '@openai/codex'),
  claude: await findCli('claude', '@anthropic-ai/claude-code'),
};
await mkdir(base, { recursive: true });
const directory = await mkdtemp(path.join(base, 'real-browser-clients-'));
const extension = path.join(directory, 'extension');
const clientDirectory = path.join(directory, 'client');
const serverEnv = {
  LOEFO_STATE_DIR: path.join(directory, 'state'),
  LOEFO_FILE_ROOTS: JSON.stringify([clientDirectory]),
  LOEFO_UPDATE_CHECK: '0',
};
const fixture = Object.fromEntries(Object.keys(clients).map(name => [
  name, { before: 'Pending ' + randomBytes(6).toString('hex'), after: 'Confirmed ' + randomBytes(6).toString('hex'), clicks: 0 },
]));
const server = createServer((req, res) => {
  const [, name, action] = req.url.split('/');
  if (!Object.hasOwn(fixture, name)) return res.writeHead(404).end();
  const ticket = fixture[name];
  if (action === 'confirm' && req.method === 'POST') {
    ticket.clicks++;
    return res.writeHead(200, { 'content-type': 'text/plain' }).end(ticket.after);
  }
  res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' }).end(
    '<!doctype html><title>Loefo client verification</title><h1>Review ticket</h1><p role="status">' + ticket.before +
    '</p><button id="confirm">Confirm ticket</button><script>document.getElementById("confirm").onclick=async()=>{' +
    'const reply=await fetch("/' + name + '/confirm",{method:"POST"});document.querySelector("[role=status]").textContent=await reply.text();' +
    'document.getElementById("confirm").disabled=true}</script>',
  );
});
let browser;
try {
  await mkdir(clientDirectory);
  await mkdir(serverEnv.LOEFO_STATE_DIR);
  const host = { command: process.execPath, args: [path.join(root, 'dist/host/mcp.js')], env: serverEnv };
  const config = path.join(directory, 'mcp.json');
  await writeFile(config, JSON.stringify({ mcpServers: { loefo: host } }));
  await cp(path.join(root, 'dist/extension'), extension, { recursive: true });
  const manifestPath = path.join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(manifest.name, 'Loefo Browser');
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launchPersistentContext(path.join(directory, 'profile'), {
    channel: 'chromium', headless: true,
    env: { ...process.env, ...serverEnv, LOEFO_BROWSER_NAME: 'Loefo fixture' },
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  const panel = await browser.newPage();
  const extensionId = (await readFile(path.join(root, 'extension-id.txt'), 'utf8')).trim();
  await panel.goto('chrome-extension://' + extensionId + '/panel.html');
  await panel.waitForFunction(() => document.querySelector('#connection')?.textContent === 'Lokální host připojený');
  const { data } = await panel.evaluate(() => chrome.runtime.sendMessage({ command: 'status' }));
  assert(data.profile.mcpEnabled && !data.profile.vaultEnabled);

  for (const [name, [command, ...prefix]] of Object.entries(clients)) {
    const url = 'http://127.0.0.1:' + server.address().port + '/' + name;
    const prompt = 'Use only the loefo MCP browser server. List profiles, create a named session, and open ' + url +
      ' with waitForReady true. Read the full Pending status, click Confirm ticket once, read the updated Confirmed status, ' +
      'then release the session and its tabs. Return both complete status strings verbatim.';
    const args = name === 'claude' ? [
      '-p', '--restricted', '--strict-mcp-config', '--mcp-config', config, '--tools', '',
      '--allowedTools', tools.map(tool => 'mcp__loefo__' + tool).join(','), '--permission-mode', 'dontAsk',
      '--no-session-persistence', '--output-format', 'json', '--effort', 'low', prompt,
    ] : [
      'exec', '--ephemeral', '--ignore-user-config', '-s', 'read-only', '--skip-git-repo-check', '--json', '-C', clientDirectory,
      '-c', 'mcp_servers.loefo.command=' + JSON.stringify(host.command),
      '-c', 'mcp_servers.loefo.args=' + JSON.stringify(host.args),
      ...Object.entries(serverEnv).flatMap(([key, value]) => ['-c', 'mcp_servers.loefo.env.' + key + '=' + JSON.stringify(value)]),
      '-c', 'mcp_servers.loefo.enabled_tools=' + JSON.stringify(tools),
      ...tools.flatMap(tool => ['-c', 'mcp_servers.loefo.tools.' + tool + '.approval_mode="approve"']),
      '-c', 'model_reasoning_effort="low"', prompt,
    ];
    const request = exec(command, [...prefix, ...args], {
      cwd: clientDirectory, windowsHide: true, timeout: 240_000, maxBuffer: 8 * 1024 * 1024,
    });
    request.child.stdin.end();
    const { stdout } = await request;
    const message = name === 'claude'
      ? JSON.parse(stdout).result
      : stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(e => e.item?.type === 'agent_message').at(-1)?.item.text;
    assert.equal(fixture[name].clicks, 1, name + ' must click exactly once');
    assert(message?.includes(fixture[name].before) && message.includes(fixture[name].after), name + ' must report both observed states');
    console.log(name + ' passed. ' + fixture[name].before + ' → ' + fixture[name].after + ', one click.');
  }
} finally {
  await browser?.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  assert.equal(path.dirname(directory), base);
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
