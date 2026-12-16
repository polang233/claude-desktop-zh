// Read-only integration check against a caller-supplied official magpie host.js and Bun.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import assert from 'node:assert/strict';

const flags = Object.fromEntries(Array.from({ length: (process.argv.length - 2) / 2 }, (_, i) => [process.argv[2 + i * 2], process.argv[3 + i * 2]]));
for (const name of ['--bun', '--host', '--profile-dir', '--managed-root']) if (!flags[name]) throw new Error('Missing ' + name);
const project = flags['--package'] ? path.resolve(flags['--package']) : fileURLToPath(new URL('..', import.meta.url));
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-zh-host-'));
const target = path.join(temporary, 'package'), waiting = new Map();
for (const entry of ['package.json', 'bin', 'lib', 'scripts', 'integrations', 'vendor']) {
  fs.cpSync(path.join(project, entry), path.join(target, entry), {
    recursive: true, filter: file => path.basename(file) !== '.runtime-session'
  });
}
const options = {
  projectDirectory: target, nodeExecutable: process.execPath, profileDirectory: path.resolve(flags['--profile-dir']),
  managedRoot: path.resolve(flags['--managed-root']), stateDirectory: path.join(temporary, 'state'),
  mode: 'copy', allowWrites: false, autoSync: false, runtimeAutoLoad: false
};
const spec = 'magpie-claude-zh';
fs.writeFileSync(path.join(temporary, 'plugins.json'), JSON.stringify({ plugins: [{ spec, options }] }));
const child = spawn(flags['--bun'], ['run', path.resolve(flags['--host'])], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd: temporary, env: { ...process.env, MAGPIE_NO_ACCOUNTS: '1' } });
let stderr = '', next = 0;
child.stderr.on('data', chunk => { stderr += chunk; });
readline.createInterface({ input: child.stdout }).on('line', line => {
  let message; try { message = JSON.parse(line); } catch { return; }
  const pair = waiting.get(message.id); if (!pair) return;
  waiting.delete(message.id); clearTimeout(pair.timer);
  if (message.error) pair.reject(new Error(message.error.message)); else pair.resolve(message.result);
});
function rpc(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('Host timeout: ' + method)); }, 15000);
    waiting.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
}
try {
  const init = await rpc('init', { directory: temporary, authPath: path.join(temporary, 'auth.json'), plugins: [{ spec, target, options }] });
  assert(!init.plugins?.[0]?.error, init.plugins?.[0]?.error);
  const names = init.plugins?.[0]?.tools?.map(tool => tool.name) ?? [];
  assert(names.includes('claude_zh_manage'), 'This host does not expose tool hooks. Upgrade magpie before relying on tools.');
  const call = async (name, args = {}) => JSON.parse((await rpc('tool', { spec, name, args, ms: 12000, agent: 'integration-test' })).text);
  const detected = await call('claude_zh_manage', { action: 'detect' });
  const status = fs.existsSync(path.join(options.managedRoot, '3p-zh-state.json'))
    ? await call('claude_zh_manage', { action: 'status' }) : { status: 'not-prepared' };
  const sync = await call('claude_zh_sync_status');
  assert.equal(sync.sidebar, 'published');
  const url = new URL((await call('claude_zh_workbench')).url);
  assert.equal(url.hostname, '127.0.0.1');
  const response = await fetch(url.origin + '/api/runtime', {
    headers: { authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'), origin: 'null' },
    redirect: 'error', signal: AbortSignal.timeout(5000)
  });
  assert.equal(response.status, 200);
  // Never probe a write refusal by submitting a destructive action: host or
  // plugin regressions must not turn this read-only check into a restore.
  console.log(JSON.stringify({ hostTools: names, sidebar: sync.sidebar, runtimeHTTP: response.status, detected3p: detected.configured3p, provider: detected.provider, managedStatus: status.status, writesTested: false, realSettingsModified: false }, null, 2));
} finally {
  child.stdin.end(); child.kill();
  for (const pair of waiting.values()) clearTimeout(pair.timer);
  await new Promise(resolve => { if (child.exitCode !== null) resolve(); else { child.once('exit', resolve); setTimeout(resolve, 2000).unref(); } });
  fs.rmSync(temporary, { recursive: true, force: true });
}
