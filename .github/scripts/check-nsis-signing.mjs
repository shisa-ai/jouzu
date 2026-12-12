// Exercise Tauri's signed plugin staging without signing or publishing anything.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.platform !== 'win32') throw new Error('Windows bundler required');
const work = mkdtempSync(join(tmpdir(), 'nsis-check-'));
const launcher = resolve('apps/launcher');
const packaging = resolve('packaging/launcher');
const record = join(work, 'record.cjs');
const log = join(work, 'calls.txt');
writeFileSync(record, `const {basename}=require('node:path');
require('node:fs').appendFileSync(${JSON.stringify(log)}, basename(process.argv[2])+'\\n');`);
const config = join(work, 'bundle.json');
writeFileSync(config, JSON.stringify({bundle:{
 active:true, targets:['nsis'], icon:['icons/icon.ico'],
 windows:{
  signCommand:{cmd:'node',args:[record,'%1']},
  nsis:{installMode:'currentUser',template:join(packaging,'installer.nsi'),installerHooks:join(packaging,'installer-hooks.nsh')}
 }
}}));
execFileSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js','bundle','--config',config], {
 cwd:launcher, stdio:'inherit', timeout:300000
});
const calls = readFileSync(log,'utf8').split(/\r?\n/);
if (!calls.some(name => /^System\.dll$/i.test(name))) throw new Error('NSIS System.dll signing path not exercised');
const output = join(launcher,'src-tauri/target/release/bundle/nsis');
if (!readdirSync(output).some(name => name.endsWith('-setup.exe'))) throw new Error('Missing NSIS installer');
