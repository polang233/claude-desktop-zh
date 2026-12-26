import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readJSON, sha256 } from './common.mjs';
import { readAsar } from './asar.mjs';

const storeFamilies = new Map(['Claude_pzs8sxrjxfjjc', 'AnthropicPBC.Claude_fnn82j28hfe8t']
  .map(name => [name.toLowerCase(), name]));

function familyFromLocation(location) {
  const match = path.basename(location).match(/^([^_]+)_[\d.]+_(?:x64|arm64|x86|neutral)__([a-z0-9]+)$/i);
  const family = match && (match[1] + '_' + match[2]).toLowerCase();
  return storeFamilies.get(family) ?? null;
}

// An injected environment is a complete fixture: never mix it with live AppX data.
export function discoverInstall(env, store = env === undefined ? storeLocations : () => [], platform = process.platform,
  versionOf = env === undefined ? signedDesktopVersion : null,
  verifyExternalSignature = env === undefined ? signedExternalResource : null) {
  const live = env === undefined;
  env ??= platform === 'win32' ? windowsEnv() : process.env;
  const found = [];
  for (const location of store()) consider(found, platform === 'darwin' ? location : path.join(location, 'app'), 'store', platform);
  if (live) {
    for (const directory of runningAppDirectories(platform)) consider(found, directory, 'running', platform);
  }
  if (platform === 'darwin') {
    for (const directory of macAppCandidates(env)) consider(found, directory, 'applications', platform);
  }
  const local = env.LOCALAPPDATA;
  if (local && platform === 'win32') {
    for (const name of ['Claude', 'claude', 'AnthropicClaude']) consider(found, path.join(local, name), 'local', platform);
    considerSquirrel(found, path.join(local, 'AnthropicClaude'), versionOf, verifyExternalSignature);
    const programs = path.join(local, 'Programs');
    if (fs.existsSync(programs)) {
      for (const name of safeNames(programs)) {
        if (!/claude/i.test(name)) continue;
        consider(found, path.join(programs, name), 'user-programs', platform);
        consider(found, path.join(programs, name, 'app'), 'user-programs', platform);
      }
    }
  }
  found.sort((a, b) => a.source.localeCompare(b.source));
  if (!found.length) throw new Error('No readable Claude Desktop installation found. Install Claude, or pass --source.');
  if (found.length > 1) throw new Error('More than one Claude installation found. Pass --source. Candidates: ' + found.map(item => item.source).join('; '));
  return found[0];
}

const squirrelName = /^app-(\d{1,8}\.\d{1,8}\.\d{1,8}(?:\.\d{1,8})?)$/i;

function signedDesktopVersion(executable) {
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$file = $env:CLAUDE_ZH_CANDIDATE',
    '$signature = Get-AuthenticodeSignature -LiteralPath $file',
    "if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'Anthropic, PBC') { exit 1 }",
    '(Get-Item -LiteralPath $file).VersionInfo.ProductVersion'
  ].join('; ');
  return execFileSync(path.join(powershell, 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PSModulePath: path.join(powershell, 'Modules'), CLAUDE_ZH_CANDIDATE: executable }
  }).trim();
}

function hasAppendedCertificate(file, expected, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const dos = Buffer.alloc(64);
    if (fs.readSync(fd, dos, 0, dos.length, 0) !== dos.length || dos.readUInt16LE(0) !== 0x5a4d) return false;
    const offset = dos.readUInt32LE(0x3c);
    if (offset < 64 || offset + 24 > expected) return false;
    const pe = Buffer.alloc(24);
    if (fs.readSync(fd, pe, 0, pe.length, offset) !== pe.length || pe.readUInt32LE(0) !== 0x4550) return false;
    const optional = Buffer.alloc(pe.readUInt16LE(20));
    if (optional.length < 2 || offset + 24 + optional.length > expected ||
        fs.readSync(fd, optional, 0, optional.length, offset + 24) !== optional.length) return false;
    const magic = optional.readUInt16LE(0);
    const directory = magic === 0x20b ? 112 : magic === 0x10b ? 96 : 0;
    if (!directory || optional.length < directory + 40 || optional.readUInt32LE(directory - 4) < 5) return false;
    const start = optional.readUInt32LE(directory + 32), length = optional.readUInt32LE(directory + 36);
    return start >= offset + 24 + optional.length && start <= expected && length >= 8 && start + length === size;
  } finally { fs.closeSync(fd); }
}

function signedExternalResource(executable) {
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$signature = Get-AuthenticodeSignature -LiteralPath $env:CLAUDE_ZH_CANDIDATE',
    "if ($signature.Status -ne 'Valid' -or @('Anthropic, PBC','Microsoft Corporation') -notcontains $signature.SignerCertificate.GetNameInfo('SimpleName',$false)) { exit 1 }"
  ].join('; ');
  try {
    execFileSync(path.join(powershell, 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 10000, stdio: 'ignore',
      env: { ...process.env, PSModulePath: path.join(powershell, 'Modules'), CLAUDE_ZH_CANDIDATE: executable }
    });
    return true;
  } catch { return false; }
}
// ASAR paths come from the archive. Check each directory without following
// links or junctions outside the corresponding .unpacked tree.
function completeExternalFile(file, entry, verifySignature) {
  let directory = file + '.unpacked';
  const parts = entry.path.split('/');
  for (const part of parts) {
    if (!part || /[\\:\0]|[. ]$/.test(part) || !fs.lstatSync(directory).isDirectory()) return false;
    directory = path.join(directory, part);
  }
  const stat = fs.lstatSync(directory);
  if (!stat.isFile()) return false;
  if (stat.size === entry.size) return true;
  // Electron's ASAR is generated before Authenticode is appended. A larger
  // native file is valid only when its extra bytes belong to a verified PE
  // certificate table, not merely because it is larger than the recorded size.
  return stat.size > entry.size && verifySignature && /\.(exe|dll|node)$/i.test(directory) &&
    hasAppendedCertificate(directory, entry.size, stat.size) && verifySignature(directory);
}

function completeArchive(file, verifySignature) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) return false;
  const archive = readAsar(file);
  try {
    return archive.entries.size > 0 && archive.list().every(entry =>
      entry.unpacked ? completeExternalFile(file, entry, verifySignature) : archive.dataOffset + entry.offset + entry.size <= stat.size);
  } finally { archive.close(); }
}

// Squirrel keeps old versions beside a launcher. Treat this as a single
// installation. While it is running, keep following the actual window.
function considerSquirrel(found, root, versionOf, verifySignature) {
  if (!versionOf || !isDirectory(root) || fs.lstatSync(root).isSymbolicLink()) return;
  if (found.some(({ source }) => pathKey(path.dirname(source), 'win32') === pathKey(root, 'win32')
      && squirrelName.test(path.basename(source)))) return;
  const versions = safeNames(root).filter(name => squirrelName.test(name));
  versions.sort((a, b) => {
    const left = a.slice(4).split('.').map(Number), right = b.slice(4).split('.').map(Number);
    for (let i = 0; i < 4; i++) {
      const difference = (right[i] ?? 0) - (left[i] ?? 0);
      if (difference) return difference;
    }
    return b.length - a.length;
  });
  for (const name of versions) {
    const source = path.join(root, name);
    const exe = path.join(source, 'claude.exe'), resources = path.join(source, 'resources');
    try {
      if (!fs.lstatSync(source).isDirectory() || !fs.lstatSync(resources).isDirectory()
          || !fs.lstatSync(exe).isFile() || !fs.statSync(exe).size) continue;
      if (!completeArchive(path.join(resources, 'app.asar'), verifySignature) ||
          !completeArchive(path.join(resources, 'ion-dist.asar'), verifySignature)) continue;
      if (versionOf(exe) !== name.slice(4)) continue;
      consider(found, source, 'squirrel', 'win32');
      return;
    } catch { /* Incomplete update, unreadable files or unverified publisher. */ }
  }
}

export function runtimeSourceBinding(source = discoverInstall().source) {
  source = path.resolve(source);
  const executable = fs.statSync(path.join(source, 'Claude.exe'), { bigint: true });
  if (!executable.isFile()) throw new Error('No readable Claude Desktop executable found.');
  // AppX upgrades change the installation path. File identities also catch
  // unpacked installations and replacements made at the same path.
  const resources = ['app.asar', 'ion-dist.asar', 'ion-dist', 'ion-dist/assets', 'ion-dist/i18n/en-US.json'];
  const files = resources.map(name => {
    try { return fs.statSync(path.join(source, 'resources', name), { bigint: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
  });
  const revision = sha256(JSON.stringify([source.toLowerCase(), ...[executable, ...files].map(stat =>
    stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String))]));
  return { source, revision };
}

export function supportsRuntimeProvider(provider) {
  return ['gateway', 'anthropicAws', 'anthropicGoogleCloud', 'anthropic', 'bedrock', 'vertex', 'mantle', 'foundry'].includes(provider);
}

export function discoverProfiles(env = windowsEnv(), explicitDirectory) {
  const profiles = [];
  for (const directory of uniquePaths(explicitDirectory ? [explicitDirectory] : profileCandidates(env))) {
    const configPath = path.join(directory, 'claude_desktop_config.json');
    if (!fs.existsSync(configPath)) continue;
    let config;
    try { config = readJSON(configPath); } catch { continue; }
    if (config.deploymentMode !== '3p') continue;
    const metaPath = path.join(directory, 'configLibrary', '_meta.json');
    if (!fs.existsSync(metaPath)) continue;
    let meta;
    try { meta = readJSON(metaPath); } catch { continue; }
    if (typeof meta.appliedId !== 'string' || !/^[a-f0-9-]{36}$/i.test(meta.appliedId)) continue;
    const profilePath = path.join(directory, 'configLibrary', meta.appliedId + '.json');
    if (!fs.existsSync(profilePath)) continue;
    let profile;
    try { profile = readJSON(profilePath); } catch { continue; }
    if (!supportsRuntimeProvider(profile.inferenceProvider)) continue;
    profiles.push({ directory, profilePath, provider: profile.inferenceProvider });
  }
  profiles.sort((a, b) => a.directory.localeCompare(b.directory));
  if (!profiles.length) throw new Error('No 3p Gateway or supported third-party profile found. Configure Claude Desktop first.');
  if (profiles.length > 1) throw new Error('More than one 3p profile found. Pass --profile-dir. Candidates: ' + profiles.map(item => item.directory).join('; '));
  return profiles[0];
}

export function discoverCaches(env, store = env === undefined ? storeLocations : () => []) {
  env ??= windowsEnv();
  const profiles = profileCandidates(env);
  const local = env.LOCALAPPDATA;
  if (local) profiles.push(path.join(local, 'Claude'));
  if (process.platform === 'darwin') {
    const home = env.HOME || os.homedir();
    profiles.push(path.join(home, 'Library', 'Application Support', 'Claude'));
    profiles.push(path.join(home, 'Library', 'Application Support', 'Claude-3p'));
  }
  for (const location of store()) {
    const family = familyFromLocation(location);
    if (local && family) {
      const roaming = path.join(local, 'Packages', family, 'LocalCache', 'Roaming');
      profiles.push(path.join(roaming, 'Claude'), path.join(roaming, 'Claude-3p'));
    }
  }
  return uniquePaths(profiles.map(directory => path.join(directory, 'Cache', 'Cache_Data'))).filter(isDirectory);
}

export function defaultLayout(env) {
  const home = env === undefined ? os.homedir() : env.USERPROFILE || env.HOME || '.';
  env ??= windowsEnv();
  const base = path.resolve(env.LOCALAPPDATA || path.join(home, '.local'), 'claude-desktop-3p-zh');
  return { managedRoot: path.join(base, 'copy'), catalogDirectory: path.join(base, 'catalogs'), originalStateDirectory: path.join(base, 'original') };
}

// Discovery is a read-only report. Missing installations or profiles must not
// prevent a controller from recovering an existing managed copy.
export function discover(options = {}, env, store, platform = process.platform) {
  const result = {
    source: options.source ? path.resolve(options.source) : null,
    profileDirectory: options.profileDirectory ? path.resolve(options.profileDirectory) : null,
    gatewayProfile: options.gatewayProfile ? path.resolve(options.gatewayProfile) : null,
    managedRoot: path.resolve(options.managedRoot ?? defaultLayout(env).managedRoot),
    catalogDirectory: path.resolve(options.catalogDirectory ?? '.catalogs'),
    caches: [],
    issues: []
  };
  function attempt(field, callback) {
    try { callback(); } catch (error) { result.issues.push({ field, message: error.message }); }
  }
  if (!result.source) attempt('source', () => { result.source = discoverInstall(env, store, platform).source; });
  if (!result.gatewayProfile) attempt('profileDirectory', () => {
    const profile = discoverProfiles(env, result.profileDirectory);
    result.profileDirectory = profile.directory;
    result.gatewayProfile = profile.profilePath;
  });
  attempt('caches', () => { result.caches = options.cache ? [path.resolve(options.cache)] : discoverCaches(env, store); });
  return result;
}

function profileCandidates(env) {
  const values = [];
  const local = env.LOCALAPPDATA, roaming = env.APPDATA;
  if (local) {
    values.push(path.join(local, 'Claude-3p'));
    const packages = path.join(local, 'Packages');
    if (fs.existsSync(packages)) {
      for (const name of safeNames(packages)) {
        if (!storeFamilies.has(name.toLowerCase())) continue;
        values.push(path.join(packages, name, 'LocalCache', 'Roaming', 'Claude-3p'));
        values.push(path.join(packages, name, 'LocalCache', 'Roaming', 'Claude'));
      }
    }
  }
  if (roaming) values.push(path.join(roaming, 'Claude-3p'), path.join(roaming, 'Claude'));
  if (process.platform === 'darwin') {
    const home = env.HOME || os.homedir();
    values.push(path.join(home, 'Library', 'Application Support', 'Claude-3p'));
    values.push(path.join(home, 'Library', 'Application Support', 'Claude'));
  }
  return values;
}
function pathKey(value, platform = process.platform) {
  const resolved = path.resolve(value);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}
function uniquePaths(values) {
  const seen = new Set();
  return values.map(value => path.resolve(value)).filter(value => {
    const key = pathKey(value);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}
function isDirectory(directory) {
  try { return fs.statSync(directory).isDirectory(); } catch { return false; }
}
function consider(found, source, kind, platform = process.platform) {
  const location = path.dirname(source);
  if (platform === 'win32' && path.basename(path.dirname(location)).toLowerCase() === 'windowsapps' && !familyFromLocation(location)) return;
  if (found.some(item => pathKey(item.source, platform) === pathKey(source, platform))) return;
  const mac = platform === 'darwin';
  const executable = mac ? path.join(source, 'Contents', 'MacOS', 'Claude') : path.join(source, 'claude.exe');
  const resources = mac ? path.join(source, 'Contents', 'Resources') : path.join(source, 'resources');
  const frontend = fs.existsSync(path.join(resources, 'ion-dist.asar'))
    || isDirectory(path.join(resources, 'ion-dist'));
  if (fs.existsSync(executable) && frontend) found.push({ source: path.resolve(source), kind });
}
function windowsEnv(env = process.env) {
  if (process.platform !== 'win32') return env;
  const home = env.USERPROFILE || os.homedir();
  return { ...env, LOCALAPPDATA: env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), APPDATA: env.APPDATA || path.join(home, 'AppData', 'Roaming') };
}
function storeLocations() {
  if (process.platform !== 'win32') return [];
  try {
    const query = 'ConvertTo-Json -Compress -InputObject @(Get-AppxPackage -Name "*Claude*" | Select-Object PackageFamilyName,InstallLocation)';
    const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    return JSON.parse(output).filter(pkg => storeFamilies.has(pkg.PackageFamilyName?.toLowerCase()) && pkg.InstallLocation)
      .map(pkg => pkg.InstallLocation);
  } catch { return []; }
}
function runningAppDirectories(platform = process.platform) {
  if (platform === 'win32') {
    try {
      const script = "Get-CimInstance Win32_Process -Filter \"name = 'claude.exe'\" | Select-Object -ExpandProperty ExecutablePath";
      const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
      return uniquePaths(output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(file => path.dirname(file)));
    } catch { return []; }
  }
  if (platform === 'darwin') {
    try {
      const output = execFileSync('ps', ['-axo', 'comm='], { encoding: 'utf8', timeout: 15000 });
      return uniquePaths(output.split(/\r?\n/).map(line => line.trim()).filter(file => file.endsWith('/Contents/MacOS/Claude')).map(file => file.slice(0, -'/Contents/MacOS/Claude'.length)));
    } catch { return []; }
  }
  return [];
}
function macAppCandidates(env) {
  const home = env.HOME || os.homedir();
  return uniquePaths([
    '/Applications/Claude.app',
    path.join(home, 'Applications', 'Claude.app'),
    path.join(home, 'Applications', 'Claude Desktop.app')
  ]);
}
function safeNames(directory) {
  try { return fs.readdirSync(directory); } catch { return []; }
}
