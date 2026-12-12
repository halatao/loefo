import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../scripts/triage-desktop-trace.mjs', import.meta.url));
const marker = 'private-user-content-517';
type Fields = Record<string, unknown>;

function row(seq: number, event: string, tool: string, fields: Fields = {}) {
  return {employee: marker, job: marker, sessionId: 'original', seq, event, tool, ...fields};
}

function run(rows: Fields[] | string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'loefo-triage-'));
  const file = path.join(dir, marker + '.jsonl');
  try {
    writeFileSync(file, typeof rows === 'string' ? rows : rows.map(r => JSON.stringify(r)).join('\n'));
    return spawnSync(process.execPath, [script, file], {encoding: 'utf8'});
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

const seqStart = (seq: number, extra: Fields = {}) => row(seq, 'rpc-start', 'desktop_sequence', {steps: 2, ...extra});
const seqEnd = (seq: number, extra: Fields = {}) => row(seq, 'rpc-end', 'desktop_sequence',
  {ok: false, code: 'action_outcome_unknown', completedSteps: 2, ...extra});

test('pairs complete calls, groups findings per job and emits only controlled aggregate metadata', () => {
  const result = run([
    seqStart(1, {url: 'https://' + marker, detail: marker}), seqEnd(1), seqStart(2), seqEnd(2),
    row(3, 'rpc-start', 'desktop_click', {windowId: 3}), row(3, 'rpc-end', 'desktop_click', {ok: true, outcome: 'dispatched'}),
    row(4, 'rpc-start', 'desktop_observe', {filtered: false, windowId: 3}), row(4, 'rpc-end', 'desktop_observe', {ok: true}),
  ]);
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout + result.stderr, /private-user-content|https?:|original/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.scope, 'all_recorded_runs_including_replays');
  assert.equal(report.runsAnalyzed, 1);
  assert.equal(report.completeCalls, 4);
  assert.deepEqual(report.findings.map((f: Fields) => [f.signature, f.classification, f.occurrences, f.affectedJobs]), [
    ['desktop.sequence.acknowledged-unknown', 'confirmed_error', 2, 1],
    ['desktop.observe.after-input', 'optimization_candidate', 1, 1],
  ]);
});

test('partial, duplicate, reordered and unpaired calls cannot prove a receipt error', () => {
  const result = run([
    seqStart(1), seqEnd(1, {completedSteps: 1}), seqStart(2), seqEnd(2, {uncertainStep: 2}),
    seqStart(3), seqEnd(3, {postObservation: 'not_attempted'}), seqStart(4), seqEnd(4), seqEnd(4),
    seqEnd(5), seqStart(5), seqStart(6), seqEnd(6, {sessionId: 'different'}),
    seqStart(7), seqEnd(7, {job: 'different'}), seqStart(8),
    row(0, 'proxy-start', ''), seqEnd(8), seqStart(9), row(9, 'rpc-end', 'desktop_type', {ok: false, completedSteps: 2}),
  ]);
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout).findings, []);
});

test('a modern acknowledged dispatch with unavailable verification is normal until conflated with a generic failure', () => {
  const result = run([
    seqStart(1), row(1, 'rpc-end', 'desktop_sequence',
      {ok: true, outcome: 'dispatched', completedSteps: 2, postObservation: 'unavailable'}),
    seqStart(2), seqEnd(2, {postObservation: 'unavailable'}),
  ]);
  assert.equal(result.status, 0);
  const {findings} = JSON.parse(result.stdout);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].signature, 'desktop.sequence.acknowledged-unknown');
  assert.equal(findings[0].occurrences, 1);
});

test('reads after partial dispatch, unavailable observation, different window, filtering or overlapping calls are excluded', () => {
  const rows: Fields[] = [];
  function pair(n: number, outcome: string, extra: Fields, read: Fields, overlap = false) {
    const first = seqStart(n, {windowId: 7});
    const last = row(n, 'rpc-end', 'desktop_sequence', {ok: true, outcome, ...extra});
    const observe = row(n + 1, 'rpc-start', 'desktop_observe', {filtered: false, windowId: 7, ...read});
    rows.push(first, ...(overlap ? [observe, last] : [last, observe]), row(n + 1, 'rpc-end', 'desktop_observe', {ok: true}));
  }
  pair(1, 'stopped', {}, {});
  pair(3, 'dispatched', {postObservation: 'unavailable'}, {});
  pair(5, 'dispatched', {}, {filtered: true});
  pair(7, 'verified', {}, {windowId: 14});
  pair(9, 'verified', {}, {}, true);
  pair(11, 'dispatched', {completedSteps: 1}, {});
  const result = run(rows);
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout).findings, []);
});

test('invalid input returns a fixed diagnostic without copying any part of the trace or path', () => {
  const result = run('{}\n{"message":' + marker);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'Invalid JSON at line 2');
  assert.equal(result.stdout, '');
});
