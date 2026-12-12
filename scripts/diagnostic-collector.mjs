import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const retentionMs = 30 * 24 * 60 * 60 * 1000;
const bodyLimit = 1024;
const batchLimit = 100000;
const rules = new Map([
  ['desktop.sequence.acknowledged-unknown', 'desktop'],
  ['desktop.observe.after-input', 'desktop'],
  ['desktop.driver.unavailable', 'desktop'],
  ['browser.transport.unavailable', 'browser'],
]);
const fields = ['schemaVersion', 'batchId', 'component', 'version', 'rule', 'count'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const release = /^(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}$/;

function valid(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field)) &&
    value.schemaVersion === 1 && typeof value.batchId === 'string' && uuid.test(value.batchId) &&
    rules.has(value.rule) && rules.get(value.rule) === value.component &&
    typeof value.version === 'string' && release.test(value.version) &&
    Number.isInteger(value.count) && value.count >= 1 && value.count <= 1000;
}

function reply(req, res, status) {
  res.setHeader('Cache-Control', 'no-store');
  if (status >= 400) {
    res.shouldKeepAlive = false;
    req.resume();
  }
  if (status === 429 || status === 503) res.setHeader('Retry-After', '60');
  res.writeHead(status).end();
}

async function receive(req, res, store) {
  if (req.url !== '/v1/diagnostics') return reply(req, res, 404);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return reply(req, res, 405);
  }
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '') ||
      (req.headers['content-encoding'] ?? 'identity') !== 'identity') return reply(req, res, 415);
  if (Number(req.headers['content-length']) > bodyLimit) return reply(req, res, 413);
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > bodyLimit) return reply(req, res, 413);
    chunks.push(chunk);
  }
  let report;
  try { report = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { return reply(req, res, 400); }
  if (!valid(report)) return reply(req, res, 400);
  reply(req, res, store(report));
}

export function createDiagnosticCollector({ database, now = Date.now, maxBatches = batchLimit, maxRequestsPerMinute = 600 }) {
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA busy_timeout=500;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS diagnostic_batches (
      batch_id TEXT PRIMARY KEY, component TEXT NOT NULL, version TEXT NOT NULL,
      rule TEXT NOT NULL, occurrences INTEGER NOT NULL, received_ms INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS diagnostic_expiry ON diagnostic_batches(received_ms);
  `);
  const prune = db.prepare('DELETE FROM diagnostic_batches WHERE received_ms <= ?');
  const find = db.prepare('SELECT component, version, rule, occurrences FROM diagnostic_batches WHERE batch_id = ?');
  const total = db.prepare('SELECT COUNT(*) AS n FROM diagnostic_batches');
  const insert = db.prepare('INSERT INTO diagnostic_batches VALUES (?, ?, ?, ?, ?, ?)');
  prune.run(now() - retentionMs);

  function store(report) {
    const time = now(), id = report.batchId.toLowerCase();
    db.exec('BEGIN IMMEDIATE');
    try {
      prune.run(time - retentionMs);
      const old = find.get(id);
      let status = 204;
      if (old) {
        if (old.component !== report.component || old.version !== report.version ||
            old.rule !== report.rule || old.occurrences !== report.count) status = 409;
      } else if (total.get().n >= maxBatches) {
        status = 503;
      } else {
        insert.run(id, report.component, report.version, report.rule, report.count, time);
      }
      db.exec('COMMIT');
      return status;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  let minute = -1, requests = 0;
  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000, keepAliveTimeout: 3000,
    connectionsCheckingInterval: 1000, maxHeaderSize: 4096 }, (req, res) => {
    const currentMinute = Math.floor(now() / 60000);
    if (minute !== currentMinute) { minute = currentMinute; requests = 0; }
    if (++requests > maxRequestsPerMinute) return reply(req, res, 429);
    receive(req, res, store).catch(() => {
      if (!res.headersSent && !res.destroyed) reply(req, res, 503);
    });
  });
  server.maxConnections = 32;
  server.maxHeadersCount = 32;
  // Expire old rows even when no new reports arrive.
  const timer = setInterval(() => {
    try { prune.run(now() - retentionMs); } catch { /* The next sweep or insert will retry. */ }
  }, 3600000).unref();
  return {
    server,
    async close() {
      clearInterval(timer);
      if (server.listening) await new Promise(resolveClose => server.close(resolveClose));
      db.close();
    },
  };
}

export function readDiagnosticSummary(database, now = Date.now()) {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    return db.prepare(`SELECT component, version, rule, COUNT(*) AS batches, SUM(occurrences) AS occurrences
      FROM diagnostic_batches WHERE received_ms > ?
      GROUP BY component, version, rule ORDER BY component, version, rule`).all(now - retentionMs);
  } finally { db.close(); }
}

async function main(args) {
  const [command, database, port = '4827'] = args;
  if (command === 'summary' && args.length === 2) {
    console.log(JSON.stringify(readDiagnosticSummary(database)));
    return;
  }
  if (command !== 'serve' || !database || args.length > 3 || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw Error('usage');
  }
  process.umask(0o077);
  const collector = createDiagnosticCollector({ database });
  await new Promise((ready, fail) => {
    collector.server.once('error', fail);
    collector.server.listen(Number(port), '127.0.0.1', ready);
  });
  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    void collector.close().catch(() => { process.exitCode = 1; });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message === 'usage'
      ? 'Usage: node scripts/diagnostic-collector.mjs serve DATABASE [PORT] | summary DATABASE'
      : 'Diagnostic collector could not complete the command.');
    process.exitCode = 1;
  });
}
