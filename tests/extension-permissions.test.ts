import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {preserveExtensionPermissions} from '../scripts/distribution/extension-permissions.mjs';

test('upgrading a scoped unpacked extension retains its access and flags conflicting manifest changes',async()=>{
  const base=path.resolve('.test-state');await mkdir(base,{recursive:true});
  const fixture=await mkdtemp(path.join(base,'permission-upgrade-'));
  try{
    const [baseline,installed,next]=['baseline','installed','next'].map(folder=>path.join(fixture,folder));
    const standard={key:'fixture',version:'0.6.4',host_permissions:['https://*/*'],permissions:['tabs','debugger']};
    const scoped={...standard,host_permissions:['https://example.test/*'],permissions:['tabs']};
    const target={...standard,version:'0.6.6'};
    for(const [directory,manifest] of [[baseline,standard],[installed,scoped],[next,target]] as const){
      await mkdir(directory);await writeFile(path.join(directory,'manifest.json'),JSON.stringify(manifest));
    }
    await preserveExtensionPermissions(baseline,installed,next);
    await preserveExtensionPermissions(baseline,installed,next);
    assert.deepEqual(JSON.parse(await readFile(path.join(next,'manifest.json'),'utf8')),{...scoped,version:target.version});
    await writeFile(path.join(next,'manifest.json'),JSON.stringify({...target,host_permissions:['https://other.test/*']}));
    await assert.rejects(preserveExtensionPermissions(baseline,installed,next),/review_required/);
  }finally{await rm(fixture,{recursive:true,force:true});}
});
