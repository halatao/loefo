import {homedir} from 'node:os';
import path from 'node:path';

type DesktopRule = 'desktop.sequence.acknowledged-unknown' | 'desktop.observe.after-input' | 'desktop.driver.unavailable';
const inputTools = new Set(['desktop_click', 'desktop_type', 'desktop_key', 'desktop_sequence']);
const driverFailures = new Set(['driver_unavailable', 'driver_disconnected', 'driver_version_mismatch']);

export function desktopReportingDirectory() {
  return path.join(homedir(), '.local', 'state', 'loefo-desktop');
}

function fields(value:unknown): Record<string,unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string,unknown> : {};
}

interface WindowRef { id:number; pid:number }
const followupWindowMs = 5000;

function observedWindow(body:Record<string,unknown>):WindowRef | undefined {
  const window = fields(body.window);
  if(body.accessibility !== 'available' || body.truncated !== false || window.focused !== true ||
      typeof window.id !== 'number' || !Number.isSafeInteger(window.id) || window.id < 1 ||
      typeof window.pid !== 'number' || !Number.isSafeInteger(window.pid) || window.pid < 1) return;
  return {id:window.id, pid:window.pid};
}

interface Call {
  number:number;
  tool:string;
  steps:number;
  overlap:boolean;
  previous?:WindowRef;
}

export class DesktopReportSignals {
  private lastCall = 0;
  private active = 0;
  private windowAfterInput?:WindowRef & { observedAt:number };

  constructor(private record:(rule:DesktopRule)=>void, private now = () => performance.now()) {}

  reset() {
    this.lastCall++;
    this.windowAfterInput = undefined;
  }

  begin(tool:string, args:unknown):Call {
    const data = fields(args);
    const previous = tool === 'desktop_observe' && data.query === undefined && data.focus !== true &&
      this.windowAfterInput && this.now() - this.windowAfterInput.observedAt <= followupWindowMs
      ? this.windowAfterInput : undefined;
    this.windowAfterInput = undefined;
    const steps = tool === 'desktop_sequence' ? (Array.isArray(data.steps) ? data.steps.length : 0) : 1;
    return {number:++this.lastCall, tool, steps, previous, overlap:this.active++ > 0};
  }

  finish(call:Call, result:unknown, errorCode?:string) {
    this.active--;
    const body = fields(result);
    if(driverFailures.has(errorCode ?? '') ||
        (!errorCode && body.postObservation === 'unavailable' && typeof body.reason === 'string' && driverFailures.has(body.reason))) {
      this.record('desktop.driver.unavailable');
    }
    if(errorCode) {
      if(call.tool === 'desktop_sequence' && errorCode === 'action_outcome_unknown' &&
          call.steps >= 1 && call.steps <= 8 && body.completedSteps === call.steps && body.uncertainStep === undefined &&
          (body.postObservation === 'unavailable' || body.postObservation === undefined)) {
        this.record('desktop.sequence.acknowledged-unknown');
      }
      return;
    }
    if(call.overlap || call.number !== this.lastCall) return;
    if(inputTools.has(call.tool) && body.completedSteps === call.steps && body.uncertainStep === undefined &&
        (body.outcome === 'dispatched' || body.outcome === 'verified') && body.postObservation === 'observed') {
      const observed = observedWindow(body);
      if(observed) this.windowAfterInput = {...observed, observedAt:this.now()};
    } else if(call.previous) {
      const current = observedWindow(body);
      if(current && current.id === call.previous.id && current.pid === call.previous.pid) {
        this.record('desktop.observe.after-input');
      }
    }
  }
}
