import path from 'node:path';
import {atomicJson,json,plainDirectory} from './files.mjs';

const fields=['permissions','optional_permissions','host_permissions','optional_host_permissions'];

function normalized(list) {
  if(list===undefined)return '[]';
  if(!Array.isArray(list)||list.some(value=>typeof value!=='string'||value.length>2000))throw new Error('extension_permissions_review_required');
  return JSON.stringify([...new Set(list)].sort());
}

export async function preserveExtensionPermissions(previousBaseline,installedDirectory,nextDirectory){
  const [before,installed,next]=await Promise.all([previousBaseline,installedDirectory,nextDirectory].map(async directory=>{
    await plainDirectory(directory);
    return json(path.join(directory,'manifest.json'));
  }));
  if(!before.key||before.key!==installed.key||before.key!==next.key||before.version!==installed.version)throw new Error('extension_permissions_review_required');
  let changed=false;
  for(const field of fields){
    const baseline=normalized(before[field]),actual=normalized(installed[field]),replacement=normalized(next[field]);
    if(actual===baseline||actual===replacement)continue;
    if(baseline!==replacement)throw new Error('extension_permissions_review_required');
    if(installed[field]===undefined)delete next[field];
    else next[field]=installed[field];
    changed=true;
  }
  if(changed)await atomicJson(path.join(nextDirectory,'manifest.json'),next);
}
