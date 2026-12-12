import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');

test('the custom NSIS template uses the qualified Tauri CLI and a signing-path build',()=>{
 const launcher='../../apps/launcher/';
 assert.equal(JSON.parse(read(launcher+'package.json')).devDependencies['@tauri-apps/cli'],'2.12.4');
 assert.equal(JSON.parse(read(launcher+'package-lock.json')).packages['node_modules/@tauri-apps/cli'].version,'2.12.4');
 const template=read('installer.nsi');
 assert.ok(template.includes('!addplugindir "{{signed_plugins_path}}"'));
 assert.ok(template.includes('!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"'));
 assert.match(read('../../.github/workflows/launcher-checks.yml'),/node .github\/scripts\/check-nsis-signing.mjs/);
});

test('release signing scripts parse without invoking signing services', {skip: process.platform !== 'win32'}, () => {
 const files = ['sign-windows.ps1','finalize-windows-bundle.ps1','publish-launcher.ps1','prepare-windows-bundle.ps1','git-environment.ps1'];
 const paths = files.map(name => "'" + fileURLToPath(new URL(name, import.meta.url)).replaceAll("'", "''") + "'").join(',');
 const script = `foreach($file in @(${paths})){$errors=$null;[void][Management.Automation.Language.Parser]::ParseFile($file,[ref]$null,[ref]$errors);if($errors.Count){$errors;exit 1}}`;
 const result = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script], {encoding:'utf8',timeout:10000,windowsHide:true});
 assert.equal(result.status, 0, result.stderr + result.stdout);
});
