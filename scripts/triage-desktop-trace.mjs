import {readFile, stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const findingDefinitions = [
  {
    signature: 'desktop.sequence.acknowledged-unknown',
    classification: 'confirmed_error',
    title: 'Desktop sequence returned an unknown outcome after acknowledging every step',
  },
  {
    signature: 'desktop.observe.after-input',
    classification: 'optimization_candidate',
    title: 'Review unfiltered observations immediately after acknowledged desktop input',
  },
];

const inputTools = new Set(['desktop_click', 'desktop_type', 'desktop_key', 'desktop_sequence']);
const windowId = id => Number.isSafeInteger(id) ? id : undefined;

function complete(call) {
  return call && !call.duplicate && call.start && call.end && call.start.line < call.end.line &&
    call.start.tool === call.end.tool && typeof call.end.ok === 'boolean';
}

function acknowledgedInput(call) {
  return complete(call) && inputTools.has(call.start.tool) && call.end.ok &&
    ['dispatched', 'verified'].includes(call.end.outcome) && !call.end.uncertain &&
    (call.start.tool !== 'desktop_sequence' || call.end.completed === undefined || call.start.steps === call.end.completed) &&
    (call.end.postObservation === undefined || call.end.postObservation === 'observed');
}

export function triageDesktopTrace(jsonl) {
  const active = new Map();
  const runs = [];
  let lineNumber = 0;
  for (const line of jsonl.split('\n')) {
    lineNumber++;
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { throw Error('Invalid JSON at line ' + lineNumber); }
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw Error('Expected an event object at line ' + lineNumber);
    }
    if (typeof event.employee !== 'string' || !event.employee || typeof event.job !== 'string' || !event.job) continue;
    if (event.session != null && typeof event.session !== 'string') continue;
    if (event.sessionId != null && typeof event.sessionId !== 'string') continue;
    const job = JSON.stringify([event.employee, event.job]);
    const key = JSON.stringify([job, event.session ?? null, event.sessionId ?? null]);
    if (['proxy-start', 'job_finished', 'model_started'].includes(event.event)) {
      active.delete(key);
      continue;
    }
    if (event.event !== 'rpc-start' && event.event !== 'rpc-end') continue;
    if (!Number.isSafeInteger(event.seq) || event.seq < 0 || typeof event.tool !== 'string' || !event.tool) continue;
    let run = active.get(key);
    if (!run) {
      run = {job, calls: new Map()};
      active.set(key, run);
      runs.push(run);
    }
    let call = run.calls.get(event.seq);
    if (!call) {
      call = {};
      run.calls.set(event.seq, call);
    }
    const common = {tool: event.tool, line: lineNumber};
    if (event.event === 'rpc-start') {
      if (call.start) call.duplicate = true;
      call.start = {...common, steps: event.steps, unfiltered: event.filtered === false, window: windowId(event.windowId)};
    } else {
      if (call.end) call.duplicate = true;
      call.end = {...common, ok: event.ok, outcome: event.outcome, completed: event.completedSteps,
        genericUnknown: event.code === 'action_outcome_unknown', uncertain: event.uncertainStep !== undefined,
        postObservation: event.postObservation};
    }
  }

  const counts = findingDefinitions.map(() => ({occurrences: 0, jobs: new Set()}));
  function record(rule, job) {
    counts[rule].occurrences++;
    counts[rule].jobs.add(job);
  }
  let completeCalls = 0;
  for (const {job, calls} of runs) {
    for (const [seq, call] of calls) {
      if (!complete(call)) continue;
      completeCalls++;
      const {start, end} = call;
      if (start.tool === 'desktop_sequence' && !end.ok && end.genericUnknown && !end.uncertain &&
          (end.postObservation === undefined || end.postObservation === 'unavailable') &&
          Number.isSafeInteger(start.steps) && start.steps >= 1 && start.steps <= 8 &&
          end.completed === start.steps) {
        record(0, job);
      }
      const prev = calls.get(seq - 1);
      if (start.tool === 'desktop_observe' && start.unfiltered && end.ok && acknowledgedInput(prev) &&
          prev.end.line < start.line &&
          (prev.start.window === undefined || start.window === undefined || prev.start.window === start.window)) {
        record(1, job);
      }
    }
  }
  return {
    schemaVersion: 1,
    scope: 'all_recorded_runs_including_replays',
    runsAnalyzed: runs.length,
    completeCalls,
    findings: findingDefinitions.flatMap((rule, i) => counts[i].occurrences
      ? [{...rule, occurrences: counts[i].occurrences, affectedJobs: counts[i].jobs.size}] : []),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) {
    console.error('Usage: node scripts/triage-desktop-trace.mjs TRACE.jsonl');
    process.exitCode = 2;
  } else {
    try {
      const info = await stat(process.argv[2]);
      if (!info.isFile() || info.size > 64 * 1024 * 1024) throw Error('Expected a trace file up to 64 MiB');
      const report = triageDesktopTrace(await readFile(process.argv[2], 'utf8'));
      console.log(JSON.stringify(report, null, 2));
    } catch (error) {
      // Filesystem errors can contain private paths. Only expose our fixed diagnostics.
      const safe = /^(?:(?:Invalid JSON|Expected an event object) at line \d+|Expected a trace file up to 64 MiB)$/;
      console.error(safe.test(error.message) ? error.message : 'Could not read the trace');
      process.exitCode = 1;
    }
  }
}
