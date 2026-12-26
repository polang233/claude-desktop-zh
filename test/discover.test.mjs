import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { discover, discoverInstall, discoverProfiles, discoverCaches, defaultLayout, runtimeSourceBinding } from '../lib/discover.mjs';

function home(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '3p-zh-discover-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { LOCALAPPDATA: path.join(root, 'Local'), APPDATA: path.join(root, 'Roaming'), ProgramFiles: path.join(root, 'Program Files'), USERPROFILE: root };
  return { root, env };
}
function app(directory) {
  fs.mkdirSync(path.join(directory, 'resources', 'ion-dist'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'claude.exe'), '');
}
function gateway(directory) {
  fs.mkdirSync(path.join(directory, 'configLibrary'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'claude_desktop_config.json'), JSON.stringify({ deploymentMode: '3p', secret: 'not-returned' }));
  fs.writeFileSync(path.join(directory, 'configLibrary', '_meta.json'), JSON.stringify({ appliedId: '00000000-0000-4000-8000-3369707a6801' }));
  fs.writeFileSync(path.join(directory, 'configLibrary', '00000000-0000-4000-8000-3369707a6801.json'), JSON.stringify({ inferenceProvider: 'gateway', inferenceGatewayApiKey: 'secret' }));
}

test('discovers one store install and its gateway without exposing the key', t => {
  const { env } = home(t);
  const source = path.join(env.ProgramFiles, 'WindowsApps', 'Claude_1.0.0.0_x64__pzs8sxrjxfjjc', 'app');
  app(source);
  const store = () => [path.dirname(source)];
  const profile = path.join(env.LOCALAPPDATA, 'Claude-3p');
  gateway(profile);
  fs.mkdirSync(path.join(env.LOCALAPPDATA, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude', 'Cache', 'Cache_Data'), { recursive: true });
  assert.equal(discoverInstall(env, store, 'win32').source, path.resolve(source));
  const found = discoverProfiles(env);
  assert.equal(found.directory, path.resolve(profile));
  assert.equal(found.provider, 'gateway');
  assert.equal(JSON.stringify(found).includes('secret'), false);
  assert.equal(discoverCaches(env, store).length, 1);
  assert.match(defaultLayout(env).managedRoot, /claude-desktop-3p-zh[\\/]copy$/);
});

test('discovers cloud inference profiles without exposing credentials', t => {
  const { env } = home(t);
  const profile = path.join(env.LOCALAPPDATA, 'Claude-3p');
  gateway(profile);
  const file = path.join(profile, 'configLibrary', '00000000-0000-4000-8000-3369707a6801.json');
  for (const inferenceProvider of ['anthropicAws', 'anthropicGoogleCloud']) {
    fs.writeFileSync(file, JSON.stringify({ inferenceProvider, key: 'secret' }));
    const found = discoverProfiles(env);
    assert.equal(found.provider, inferenceProvider);
    assert(!JSON.stringify(found).includes('secret'));
  }
});

test('ambiguous or missing installations stay unresolved', t => {
  const { env } = home(t);
  assert.throws(() => discoverInstall(env, () => [], 'win32'), /No readable Claude/);
  app(path.join(env.LOCALAPPDATA, 'Claude'));
  app(path.join(env.LOCALAPPDATA, 'Programs', 'Claude'));
  assert.throws(() => discoverInstall(env, () => [], 'win32'), /More than one/);
  assert.throws(() => discoverProfiles(env), /No 3p Gateway/);
});

test('finds package-family profiles, ignores package-full-name and unrelated publisher folders', t => {
  const { env } = home(t);
  const packages = path.join(env.LOCALAPPDATA, 'Packages');
  gateway(path.join(packages, 'Claude_1.0_arm64__pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude-3p'));
  gateway(path.join(packages, 'Claude_someoneelse', 'LocalCache', 'Roaming', 'Claude-3p'));
  const profile = path.join(packages, 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude-3p');
  gateway(profile);
  assert.equal(discoverProfiles(env).directory, profile);
});

test('deduplicates local install aliases and repeated store candidates', t => {
  const { root, env } = home(t);
  const local = path.join(env.LOCALAPPDATA, 'Claude');
  app(local);
  app(path.join(env.LOCALAPPDATA, 'claude'));
  assert.equal(discoverInstall(env, () => [], 'win32').source, local);
  const store = path.join(root, 'Claude_1.0_arm64__pzs8sxrjxfjjc');
  app(path.join(store, 'app'));
  const candidates = process.platform === 'win32' ? [store, store.toUpperCase(), store] : [store, store];
  assert.equal(discoverInstall({}, () => candidates, 'win32').source, path.join(store, 'app'));
});

test('Linux discovery does not treat LOCALAPPDATA as a Windows install directory', t => {
  const { env } = home(t);
  const source = path.join(env.LOCALAPPDATA, 'Claude');
  app(source);
  assert.equal(discoverInstall(env, () => [], 'win32').source, source);
  assert.throws(() => discoverInstall(env, () => [], 'linux'), /No readable Claude/);
});

test('runtime source identity changes for a new path or an in-place frontend replacement', t => {
  const { root } = home(t);
  const source = path.join(root, 'Claude-4');
  const updated = path.join(root, 'Claude-5');
  for (const directory of [source, updated]) {
    fs.mkdirSync(path.join(directory, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(directory, 'Claude.exe'), '');
    fs.writeFileSync(path.join(directory, 'resources', 'ion-dist.asar'), 'initial');
  }
  const initial = runtimeSourceBinding(source);
  assert.deepEqual(runtimeSourceBinding(source), initial);
  assert.notEqual(runtimeSourceBinding(updated).revision, initial.revision);
  fs.writeFileSync(path.join(source, 'resources', 'ion-dist.asar'), 'replacement frontend');
  assert.notEqual(runtimeSourceBinding(source).revision, initial.revision);
});

test('deduplicates overlapping profile and cache paths on Windows', { skip: process.platform !== 'win32' }, t => {
  const { env } = home(t);
  env.APPDATA = env.LOCALAPPDATA.toUpperCase();
  const profile = path.join(env.LOCALAPPDATA, 'Claude-3p');
  gateway(profile);
  fs.mkdirSync(path.join(profile, 'Cache', 'Cache_Data'), { recursive: true });
  assert.equal(discoverProfiles(env).directory, profile);
  assert.equal(discoverCaches(env).length, 1);
});

test('finds ARM64 family caches, scans both modes, and excludes regular files', t => {
  const { root, env } = home(t);
  const base = path.join(env.LOCALAPPDATA, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming');
  const caches = ['Claude', 'Claude-3p'].map(name => path.join(base, name, 'Cache', 'Cache_Data'));
  for (const cache of caches) fs.mkdirSync(cache, { recursive: true });
  const invalid = path.join(env.LOCALAPPDATA, 'Claude', 'Cache', 'Cache_Data');
  fs.mkdirSync(path.dirname(invalid), { recursive: true }); fs.writeFileSync(invalid, 'not a directory');
  const store = () => [path.join(root, 'Claude_2.0.0.0_arm64__pzs8sxrjxfjjc')];
  assert.deepEqual(discoverCaches(env, store).sort(), caches.sort());
  // Family caches remain discoverable after an installation disappears.
  assert.deepEqual(discoverCaches(env).sort(), caches.sort());
});

test('injected environments never query the host AppX installation or use its home', t => {
  const { env } = home(t);
  let calls = 0;
  const original = childProcess.execFileSync;
  childProcess.execFileSync = () => { calls++; throw new Error('Host access forbidden'); };
  syncBuiltinESMExports();
  try {
    assert.throws(() => discoverInstall(env, () => [], 'win32'), /No readable/);
    assert.deepEqual(discoverCaches(env), []);
    const report = discover({}, env, () => [], 'win32');
    assert.equal(report.source, null);
    assert.equal(report.profileDirectory, null);
    assert.deepEqual(report.issues.map(issue => issue.field), ['source', 'profileDirectory']);
    assert.equal(calls, 0);
    assert.equal(defaultLayout({ USERPROFILE: env.USERPROFILE }).managedRoot, path.join(env.USERPROFILE, '.local', 'claude-desktop-3p-zh', 'copy'));
  } finally { childProcess.execFileSync = original; syncBuiltinESMExports(); }
});

test('partial reports resolve source and profile independently and preserve recovery paths', t => {
  const { root, env } = home(t);
  const profile = path.join(env.LOCALAPPDATA, 'Claude-3p');
  gateway(profile);
  let result = discover({}, env, () => [], 'win32');
  assert.equal(result.source, null);
  assert.equal(result.profileDirectory, profile);
  assert.deepEqual(result.issues.map(issue => issue.field), ['source']);
  fs.rmSync(profile, { recursive: true });
  const source = path.join(env.LOCALAPPDATA, 'Claude'); app(source);
  result = discover({}, env, () => [], 'win32');
  assert.equal(result.source, source);
  assert.equal(result.gatewayProfile, null);
  assert.deepEqual(result.issues.map(issue => issue.field), ['profileDirectory']);
  assert.equal(result.managedRoot, defaultLayout(env).managedRoot);
  assert.equal(result.catalogDirectory, path.resolve('.catalogs'));
  assert.equal(JSON.stringify(result).includes('secret'), false);
  assert(!fs.existsSync(path.join(root, 'Local', 'claude-desktop-3p-zh')));
});

test('explicit discovery paths override ambiguous globals and resolve matching gateway files', t => {
  const { root, env } = home(t);
  for (const directory of [path.join(env.LOCALAPPDATA, 'Claude-3p'), path.join(env.APPDATA, 'Claude')]) gateway(directory);
  app(path.join(env.LOCALAPPDATA, 'Claude'));
  app(path.join(env.LOCALAPPDATA, 'Programs', 'Claude'));
  const profile = path.join(root, 'selected-profile'); gateway(profile);
  const options = { source: path.join(root, 'selected-app'), profileDirectory: profile, managedRoot: path.join(root, 'copy'), catalogDirectory: path.join(root, 'catalogs'), cache: path.join(root, 'cache') };
  const result = discover(options, env, () => [], 'win32');
  assert.equal(result.source, options.source);
  assert.equal(result.profileDirectory, profile);
  assert.equal(result.gatewayProfile, path.join(profile, 'configLibrary', '00000000-0000-4000-8000-3369707a6801.json'));
  assert.equal(result.managedRoot, options.managedRoot);
  assert.equal(result.catalogDirectory, options.catalogDirectory);
  assert.deepEqual(result.caches, [options.cache]);
  assert.deepEqual(result.issues, []);
  fs.rmSync(profile, { recursive: true });
  const missing = discover(options, env, () => [], 'win32');
  assert.equal(missing.profileDirectory, profile);
  assert.equal(missing.gatewayProfile, null);
  assert.equal(missing.issues[0].field, 'profileDirectory');
  const override = discover({ ...options, gatewayProfile: path.join(root, 'explicit.json') }, env, () => [], 'win32');
  assert.equal(override.gatewayProfile, path.join(root, 'explicit.json'));
  assert.deepEqual(override.issues, []);
});

function squirrel(env, version, unpackArchive, unpackSize = 3) {
  const dir = path.join(env.LOCALAPPDATA, 'AnthropicClaude', 'app-' + version);
  fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'claude.exe'), 'fixture');
  for (const file of ['app.asar', 'ion-dist.asar']) {
    const files = file === unpackArchive
      ? { native: { files: { 'addon.node': { unpacked: true, size: unpackSize } } } }
      : { entry: { offset: '0', size: 3 } };
    const table = Buffer.from(JSON.stringify({ files }));
    const header = Buffer.alloc(16);
    header.writeUInt32LE(4);
    header.writeUInt32LE(table.length + 8, 4);
    header.writeUInt32LE(table.length + 4, 8);
    header.writeUInt32LE(table.length, 12);
    fs.writeFileSync(path.join(dir, 'resources', file), Buffer.concat([header, table, Buffer.from('abc')]));
  }
  return dir;
}

test('closed Squirrel app selects newest complete verified version and follows upgrades', t => {
  const { env } = home(t);
  const old = squirrel(env, '20.9.1');
  const next = squirrel(env, '20.10.1');
  squirrel(env, '20.99.0.old');
  squirrel(env, '20.11.0');
  squirrel(env, '21.0.0');
  fs.truncateSync(path.join(next, 'resources', 'ion-dist.asar'), 16);
  const seen = [];
  const lookup = () => discoverInstall(env, () => [], 'win32', exe => {
    const version = path.basename(path.dirname(exe)).slice(4);
    seen.push(version);
    if (version === '21.0.0') throw new Error('unverified publisher');
    return version === '20.11.0' ? '20.1.0' : version;
  });
  assert.deepEqual(lookup(), { source: old, kind: 'squirrel' });
  assert.deepEqual(seen, ['21.0.0', '20.11.0', '20.9.1']);
  squirrel(env, '20.10.1');
  assert.equal(lookup().source, next);
  assert.throws(() => discoverInstall(env, () => [], 'win32', () => null), /No readable/);
});

test('Squirrel does not hide independent installations or change non-Windows discovery', t => {
  const { env } = home(t);
  squirrel(env, '20.9.1');
  app(path.join(env.LOCALAPPDATA, 'Programs', 'Claude'));
  assert.throws(() => discoverInstall(env, () => [], 'win32', () => '20.9.1'), /More than one/);
  assert.throws(() => discoverInstall(env, () => [], 'linux', () => '20.9.1'), /No readable/);
});

test('Squirrel waits for complete external files in both archives', t => {
  const { env } = home(t);
  const old = squirrel(env, '20.9.1');
  const lookup = () => discoverInstall(env, () => [], 'win32',
    exe => path.basename(path.dirname(exe)).slice(4)).source;
  for (const file of ['app.asar', 'ion-dist.asar']) {
    const next = squirrel(env, '20.10.1.2', file);
    const external = path.join(next, 'resources', file + '.unpacked', 'native', 'addon.node');
    assert.equal(lookup(), old);
    fs.mkdirSync(path.dirname(external), { recursive: true });
    fs.writeFileSync(external, 'ab');
    assert.equal(lookup(), old);
    fs.writeFileSync(external, 'abc');
    assert.equal(lookup(), next);
  }
});

test('Squirrel allows only verified certificate growth beyond an ASAR native size', t => {
  const { env } = home(t);
  const old = squirrel(env, '20.9.1');
  const expected = 512;
  const next = squirrel(env, '20.10.1', 'app.asar', expected);
  const file = path.join(next, 'resources', 'app.asar.unpacked', 'native', 'addon.node');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const version = exe => path.basename(path.dirname(exe)).slice(4);
  const verify = () => true;
  const lookup = signature => discoverInstall(env, () => [], 'win32', version, signature).source;
  const pe = Buffer.alloc(544);
  pe.writeUInt16LE(0x5a4d, 0);
  pe.writeUInt32LE(64, 0x3c);
  pe.writeUInt32LE(0x4550, 64);
  pe.writeUInt16LE(240, 64 + 20);
  const optional = 64 + 24;
  pe.writeUInt16LE(0x20b, optional);
  pe.writeUInt32LE(16, optional + 108);
  pe.writeUInt32LE(504, optional + 112 + 32); // Already signed at the ASAR size.
  pe.writeUInt32LE(40, optional + 112 + 36); // Re-signing grows the table.
  fs.writeFileSync(file, pe);
  assert.equal(lookup(() => false), old);
  assert.equal(lookup(null), old);
  assert.equal(lookup(verify), next);
  // Reject trailing data, non-PE, and newly signed payload growth.
  fs.writeFileSync(file, Buffer.concat([pe, Buffer.from([0])]));
  assert.equal(lookup(verify), old);
  fs.writeFileSync(file, Buffer.alloc(pe.length));
  assert.equal(lookup(verify), old);
  pe.writeUInt32LE(520, optional + 112 + 32);
  pe.writeUInt32LE(24, optional + 112 + 36);
  fs.writeFileSync(file, pe);
  assert.equal(lookup(verify), old);
});
