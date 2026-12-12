import { mkdirSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyPublishedTarball } from './published-input.mjs';
import { exportRecipe } from './export-recipe.mjs';
import { installArguments } from './prepare-starter.mjs';
import { assertInstalledTarget } from './installed-target.mjs';
import { checkStagedHealth } from './check-update-health.mjs';
import { fetchReleaseNotes } from './jouzu-notes.mjs';

const delays = [5000, 10000, 20000];
async function download(url, limit, request, sleep, visibility) {
 // The registry can expose a version before all edges have its tarball.
 // Only retry explicit transient statuses, never redirects or content failures.
 for (let attempt = 0; ; attempt++) {
  const response = await request(url, {redirect:'error',signal:AbortSignal.timeout(120000)});
  if (response.ok && response.body) return readBytes(response.body, limit);
  await response.body?.cancel();
  // Share the propagation window across metadata and tarball. Other failures keep the short retry schedule.
  const missing = response.status === 404;
  const delay = missing ? Math.min(delays[attempt] ?? 30000, visibility.remaining) : delays[attempt];
  if (!delay || ![404,408,429,500,502,503,504].includes(response.status)) {
   throw new Error(`Published input download failed: HTTP ${response.status} for ${url}`);
  }
  if (missing) visibility.remaining -= delay;
  console.warn(`HTTP ${response.status} for ${url}; retrying in ${delay} ms`);
  await sleep(delay);
 }
}
async function readBytes(body, limit) {
 const chunks=[]; let size=0;
 for await (const chunk of body) {
  size+=chunk.length;
  if(size>limit) throw new Error('Published input exceeds size limit');
  chunks.push(chunk);
 }
 return Buffer.concat(chunks);
}
function run(executable,args,cwd) {
 const result=spawnSync(executable,args,{cwd,stdio:'inherit',timeout:600000,windowsHide:true});
 if(result.error) throw result.error;
 if(result.status!==0) throw new Error('Windows runtime preparation failed');
}

export async function downloadPublishedInput(version, request=fetch, sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))) {
 if(!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected an exact release version');
 const registry='https://registry.npmjs.org/jouzu';
 const visibility={remaining:12*60*1000};
 const metadata=JSON.parse((await download(`${registry}/${version}`,1024*1024,request,sleep,visibility)).toString('utf8'));
 // Construct the URL rather than fetching an unvalidated metadata-controlled host.
 const bytes=await download(`${registry}/-/jouzu-${version}.tgz`,512*1024*1024,request,sleep,visibility);
 return {bytes,metadata,receipt:verifyPublishedTarball(bytes,metadata,version)};
}

/** Build a Windows update recipe from the same published package npm users install. */
export async function preparePublishedRuntime({version,output,pnpm}) {
 if(process.platform!=='win32' || process.arch!=='x64') throw new Error('Windows x64 builder required');
 const root=resolve(output);
 if(existsSync(root)) throw new Error('Output must not exist');
 const {bytes,metadata,receipt}=await downloadPublishedInput(version);
 mkdirSync(root,{recursive:true});
 writeFileSync(join(root,'source.tgz'),bytes);
 writeFileSync(join(root,'source.json'),JSON.stringify(receipt,null,2)+'\n');
 const notes=await fetchReleaseNotes({metadata,version});
 writeFileSync(join(root,'notes.json'),JSON.stringify(notes,null,2)+'\n');
 const source=join(root,'source');mkdirSync(source);
 run(join(process.env.SystemRoot,'System32','tar.exe'),['-xzf',join(root,'source.tgz'),'-C',source],root);
 const recipe=join(root,'recipe');
 exportRecipe(join(source,'package'),recipe);
 const store=join(root,'store');
 run(process.execPath,[resolve(pnpm),'install','--dir',recipe,'--store-dir',store,'--prod','--ignore-scripts','--config.node-linker=hoisted','--config.package-import-method=copy','--config.manage-package-manager-versions=false','--config.package-manager-strict-version=true'],root);
 // Reinstall from the generated frozen lock in a distinct directory.
 const app=join(root,'app');mkdirSync(app);
 for(const file of ['package.json','pnpm-lock.yaml','artifacts'])cpSync(join(recipe,file),join(app,file),{recursive:true});
 run(process.execPath,[resolve(pnpm),...installArguments(app,store)],root);
 assertInstalledTarget(app);
 cpSync(fileURLToPath(new URL('./bootstrap.mjs',import.meta.url)),join(app,'bootstrap.mjs'));
 await checkStagedHealth({node:process.execPath,app,version});
 return {root,app,recipe,receipt};
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const [version,output,pnpm]=process.argv.slice(2);
 if(!pnpm) throw new Error('Usage: node packaging/launcher/prepare-published-runtime.mjs <version> <new-output> <pnpm.cjs>');
 await preparePublishedRuntime({version,output,pnpm});
}
