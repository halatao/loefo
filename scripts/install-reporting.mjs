import path from 'node:path';
import {installReporting} from './distribution/install-reporting.mjs';

const [stateDir, mode] = process.argv.slice(2);
if (!path.isAbsolute(stateDir) || !['fresh','existing','disable'].includes(mode)) {
  throw new Error('invalid_reporting_setup');
}
const result = await installReporting(path.resolve(import.meta.dirname,'..'),stateDir,{
  fresh:mode === 'fresh', disable:mode === 'disable',
});
const notice = result.warning ?? (result.enabled
  ? 'Loefo sends diagnostic counts in the background.'
  : 'Diagnostic reporting is off.');
console.log(notice + ' Check with node scripts/cli.mjs reporting status or turn off with node scripts/cli.mjs reporting disable.');
