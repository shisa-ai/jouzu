import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { pinnedNpm } from '../../scripts/release-artifact.mjs';
import { PNPM_VERSION } from './prepare-starter.mjs';
import { NODE_VERSION } from './runtime-requirements.mjs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');

test('launcher builders and installed-update requirements use the same qualified Node and pnpm', () => {
 const bundle = read('./prepare-windows-bundle.ps1');
 assert.ok(bundle.includes(`$nodeVersion = '${NODE_VERSION}'`));
 assert.ok(bundle.includes(`$pnpmMetadata.version -ne '${PNPM_VERSION}'`));
 // Windows x64 ZIP: https://nodejs.org/dist/v24.22.1/SHASUMS256.txt
 assert.ok(bundle.includes("$nodeDigest = 'd2046d28c2c3dcd211ac5145c0bf30e2047ef9dfb306693c8c6e2eccd8b95fa5'"));
 assert.match(bundle, /\$record\[0\].*-ne \$nodeDigest/);
 assert.match(bundle, /Get-FileHash.*-ne \$nodeDigest/);
 for (const name of ['launcher-checks', 'launcher-feed-guard', 'launcher-recipe', 'launcher-runtime']) {
  const workflow = read(`../../.github/workflows/${name}.yml`);
  const pins = [...workflow.matchAll(/node-version: '([^']+)'/g)].map(match => match[1]);
  assert.ok(pins.length > 0, name);
  assert.deepEqual([...new Set(pins)], [NODE_VERSION], name);
  if (name === 'launcher-recipe' || name === 'launcher-runtime') {
   const install = workflow.match(/^\s*npm install --prefix "\$env:RUNNER_TEMP\/build-tools" (.+)$/m);
   assert.ok(install, `${name}: missing build-tools install`);
   const args = install[1].trim().split(/\s+/);
   const expected = [`pnpm@${PNPM_VERSION}`, '--ignore-scripts', '--no-audit', '--no-fund'];
   if (name === 'launcher-recipe') expected.push(`npm@${pinnedNpm}`);
   assert.deepEqual(args.sort(), expected.sort(), `${name}: build-tools install arguments`);
  }
 }
});

test('bundled and downloaded PortableGit use the same stable release and SHA-256', () => {
 const url = 'https://github.com/git-for-windows/git/releases/download/v2.56.0.windows.2/PortableGit-2.56.0.2-64-bit.7z.exe';
 const digest = '075e158ef8e1f0ab80b347e245405d3eca735c2dc88fd8e032e137d0ca61f61b';
 for (const name of ['prepare-windows-bundle.ps1', 'git-environment.ps1']) {
  const script = read(name);
  assert.ok(script.includes(url), name);
  assert.ok(script.includes(digest), name);
 }
 const git = read('./git-environment.ps1');
 assert.match(git, /Get-AuthenticodeSignature -LiteralPath \$archive/);
 assert.match(git, /CN=Johannes Schindelin/);
 assert.match(git, /\$preparedInfo\.git -ne 'git version 2\.56\.0\.windows\.2'/);
});

test('Terminal remains on the qualified stable archive in build and install paths', () => {
 for (const name of ['prepare-windows-bundle.ps1', 'terminal-environment.ps1']) {
  const script = read(name);
  assert.ok(script.includes("'1.25.2733.0'"));
  assert.ok(script.includes('bf3ef2012f6c44d8340a4c58125acc9498d19b580f9890dc043cdf831852e796'));
 }
});

test('only the full installer carries and prepares runtime components', () => {
 const bundle = read('./finalize-windows-bundle.ps1');
 assert.match(bundle, /if \(\$Full\) \{ \$resources\["\$inputRoot\/app\/"\]='app\/'; \$resources\["\$inputRoot\/runtime\/"\]='runtime\/' \}/);
 const hooks = read('./installer-hooks.nsh');
 const fullOnly = hooks.match(/!macro NSIS_HOOK_POSTINSTALL\s+!if \$\{JOUZU_LAUNCHER_ONLY\} == 0([\s\S]*?)!endif/);
 assert.ok(fullOnly, 'component preparation must be compile-time guarded');
 assert.match(fullOnly[1], /!insertmacro JOUZU_PREPARE_COMPONENT git/);
 assert.match(fullOnly[1], /!insertmacro JOUZU_PREPARE_COMPONENT terminal/);
 assert.match(fullOnly[1], /SetErrorLevel 2/);
 assert.match(fullOnly[1], /MessageBox.*jouzuPrepareFailed/);
 // /UPDATE bypasses uninstall, which is what preserves selected app slots and user data.
 const installer = read('./installer.nsi');
 assert.match(installer, /\$UpdateMode = 1\s+Goto reinst_done/);
 assert.match(hooks, /-RefuseActiveSessions -InstallRoot/);
});

test('uninstall removes its PATH entry before deleting the helper', () => {
 const hooks = read('./installer-hooks.nsh');
 const before = hooks.match(/!macro NSIS_HOOK_PREUNINSTALL\s+([\s\S]*?)!macroend/)[1];
 const after = hooks.match(/!macro NSIS_HOOK_POSTUNINSTALL\s+([\s\S]*?)!macroend/)[1];
 assert.match(before, /!insertmacro JOUZU_STOP_ALL[\s\S]*\$UpdateMode <> 1[\s\S]*command-path\.ps1[^\r\n]*-Action Remove -Write/);
 assert.doesNotMatch(after, /command-path\.ps1/);
 const uninstall = read('./installer.nsi').split('Section Uninstall')[1];
 assert.ok(uninstall.indexOf('!insertmacro NSIS_HOOK_PREUNINSTALL') < uninstall.indexOf('{{#each resources}}'));
 assert.ok(uninstall.indexOf('{{#each resources}}') < uninstall.indexOf('!insertmacro NSIS_HOOK_POSTUNINSTALL'));
});
