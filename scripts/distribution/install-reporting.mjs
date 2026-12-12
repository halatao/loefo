import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

// Only an installer may apply the default. Retained profiles can predate reporting.
export async function installReporting(payload, stateDir, {fresh, disable}) {
  try {
    const client = pathToFileURL(path.join(payload,'dist/host/reporting-client.js'));
    const {initializeReporting} = await import(client.href);
    const emptyProfile = fresh && !disable && (await readdir(stateDir)).length === 0;
    const {enabled} = await initializeReporting(stateDir,{fresh:emptyProfile,disable});
    return {enabled};
  } catch {
    if (disable) throw new Error('could_not_disable_reporting');
    return {enabled:null,warning:'Could not verify the diagnostic reporting preference.'};
  }
}
