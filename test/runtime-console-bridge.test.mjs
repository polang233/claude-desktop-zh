import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sha256 } from '../lib/common.mjs';

test('adapter watchdog bounds hangs and records whether submission might have started', { skip: process.platform !== 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zh-adapter-watchdog-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixture = path.join(root, 'adapter fixture.cjs');
  fs.writeFileSync(fixture, `
    const mode = process.argv[2];
    if (mode === 'quick') console.log(JSON.stringify({ state: 'Applied' }));
    else {
      if (mode === 'after') console.error('CLAUDE_ZH_SUBMITTING');
      setTimeout(() => {}, 10_000);
    }
  `);
  const command = `
    $ErrorActionPreference='Stop'
    $ast=[System.Management.Automation.Language.Parser]::ParseFile($env:ZH_TEST_SCRIPT,[ref]$null,[ref]$null)
    $node=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-NativeAdapter'},$true)
    . ([scriptblock]::Create($node.Extent.Text))
    $quick=Invoke-NativeAdapter $env:ZH_TEST_NODE @($env:ZH_TEST_FIXTURE,'quick') 5000
    $before=Invoke-NativeAdapter $env:ZH_TEST_NODE @($env:ZH_TEST_FIXTURE,'before') 1500
    $after=Invoke-NativeAdapter $env:ZH_TEST_NODE @($env:ZH_TEST_FIXTURE,'after') 1500
    @{quick=$quick.state;before=$before;after=$after} | ConvertTo-Json -Compress
  `;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    encoding: 'utf8', windowsHide: true, timeout: 8000,
    env: { ...process.env, ZH_TEST_NODE: process.execPath, ZH_TEST_FIXTURE: fixture, ZH_TEST_SCRIPT: path.resolve('scripts/test-runtime-autoload.ps1') }
  });
  assert.equal(result.status, 0, result.error?.message ?? (result.stderr || result.stdout));
  const { quick, before, after } = JSON.parse(result.stdout.trim());
  assert.equal(quick, 'Applied');
  assert.equal(before.state, 'AdapterTimeout');
  assert.equal(before.scriptSubmitted, false);
  assert.equal(after.state, 'AdapterTimeout');
  assert.equal(after.scriptSubmitted, true);
});

test('Windows adapter compiles and refuses decoy UI targets in self-test without touching UI', { skip: process.platform !== 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zh-console-bridge-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const payload = path.join(root, 'payload.js'), manifest = path.join(root, 'bundle.json');
  fs.writeFileSync(payload, 'inert build-only fixture');
  const catalog=path.join(root,'catalog.json');
  fs.writeFileSync(catalog,'{"locale":"zh-Hans"}');
  fs.writeFileSync(manifest, JSON.stringify({ version: 2, locale: 'zh-Hans', payload,
    payloadSha256: sha256(fs.readFileSync(payload)), sourceExecutable: path.join(root, 'Claude.exe'),
    catalogFile:catalog,catalogSha256:sha256(fs.readFileSync(catalog)),
    successMarker: 'CLAUDE_ZH_APPLIED_' + 'a'.repeat(32) }));
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File',
    path.resolve('scripts/test-runtime-autoload.ps1'), '-Manifest', manifest, '-BuildDirectory', path.join(root, 'build')],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout.trim());
  assert.equal(report.mode, 'BuildOnly');
  assert.equal(report.uiAttempted, false);
  const saved = JSON.parse(fs.readFileSync(report.report, 'utf8').replace(/^\uFEFF/, ''));
  assert.equal(saved.selfTest.state, 'SelfTestPassed');
  assert.ok(saved.selfTest.cases >= 117);
  assert.equal(saved.selfTest.uiActions, 0);
  assert.deepEqual(saved.events, []);
});
