import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [mode, configPath, argument] = process.argv.slice(2);
if (!['run', 'proxy'].includes(mode) || !argument) {
  throw Error('Usage: node measure.mjs run SERVER.json PROMPT.txt');
}
const server = JSON.parse(fs.readFileSync(configPath, 'utf8'));
if (typeof server.command !== 'string' || !Array.isArray(server.args)) throw Error('Expected a stdio command and args.');
if (mode === 'proxy') {
  const child = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  createInterface({ input: process.stdin }).on('line', line => {
    const packet = JSON.parse(line);
    if (packet.id !== undefined) pending.set(packet.id, { method: packet.method, tool: packet.params?.name, start: performance.now() });
    child.stdin.write(line + '\n');
  });
  process.stdin.on('end', () => child.stdin.end());
  createInterface({ input: child.stdout }).on('line', line => {
    const packet = JSON.parse(line);
    const call = pending.get(packet.id);
    if (call) {
      pending.delete(packet.id);
      const images = (packet.result?.content ?? []).filter(block => block.type === 'image');
      fs.appendFileSync(argument, JSON.stringify({
        method: call.method, tool: call.tool, ms: performance.now() - call.start,
        wireBytes: Buffer.byteLength(line) + 1,
        imageBytes: images.reduce((total, block) => total + Buffer.from(block.data, 'base64').length, 0),
        error: Boolean(packet.error || packet.result?.isError),
      }) + '\n');
    }
    process.stdout.write(line + '\n');
  });
  child.on('close', code => process.exit(code ?? 1));
} else {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'loefo-agent-measure-'));
  const config = path.join(directory, 'client.json'), log = path.join(directory, 'calls.jsonl');
  const prompt = fs.readFileSync(argument, 'utf8').trim();
  const script = fileURLToPath(import.meta.url);
  fs.writeFileSync(config, JSON.stringify({ mcpServers: { fixture: {
    type: 'stdio', command: process.execPath, args: [script, 'proxy', path.resolve(configPath), log],
  } } }));
  const cli = process.env.CLAUDE_CLI || 'claude';
  const options = ['--print', '--strict-mcp-config', '--mcp-config', config, '--tools', '',
    '--allowedTools', 'mcp__fixture__*', '--permission-mode', 'dontAsk', '--setting-sources', '',
    '--no-session-persistence', '--disable-slash-commands', '--model', 'claude-sonnet-4-6', '--effort', 'low',
    '--max-budget-usd', '0.8', '--output-format', 'stream-json', '--verbose', '--system-prompt',
    'Operate the supplied synthetic Linux desktop using only the supplied MCP tools. Verify the requested result, then report it briefly. Do not rely on information from previous sessions.',
    '--', prompt];
  const started = performance.now();
  const child = spawn(cli, options, { cwd: directory, stdio: ['ignore', 'pipe', 'inherit'] });
  let final;
  const models = new Set();
  createInterface({ input: child.stdout }).on('line', line => {
    const item = JSON.parse(line);
    if (item.type === 'assistant') models.add(item.message.model);
    if (item.type === 'result') final = item;
  });
  const timer = setTimeout(() => child.kill(), 160000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    console.log(JSON.stringify({ code, elapsedMs: performance.now() - started, models: [...models], turns: final?.num_turns, calls }, null, 2));
    process.exitCode = code ?? 1;
  } finally {
    clearTimeout(timer);
    fs.rmSync(directory, { force: true, recursive: true });
  }
}
