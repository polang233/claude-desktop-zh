import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { withRuntimeLock } from '../lib/runtime-lock.mjs';

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'zh-runtime-lock-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

// Darwin can report EEXIST instead of EADDRINUSE when two processes bind
// the same pathname concurrently. Inject that transient OS result so the
// regression does not depend on the runner scheduling two binds together.
const contention = process.platform === 'darwin' ? 'EEXIST' : 'EADDRINUSE';

function injectListenErrors(t, code, count = Infinity) {
  const listen = net.Server.prototype.listen;
  return t.mock.method(net.Server.prototype, 'listen', function (...args) {
    if (count-- > 0) {
      queueMicrotask(() => this.emit('error', Object.assign(new Error(code), { code })));
      return this;
    }
    return listen.apply(this, args);
  });
}

test('runtime lock retries a transient bind collision and runs the action only after acquiring the socket', async t => {
  const folder = fixture(t);
  const listen = injectListenErrors(t, contention, 1);
  let runs = 0;
  const result = await withRuntimeLock(folder, () => {
    assert.equal(listen.mock.callCount(), 2);
    runs++;
    return 'acquired';
  });
  assert.equal(result, 'acquired');
  assert.equal(runs, 1);
});

test('runtime lock does not run a non-blocking action on bind contention', async t => {
  const folder = fixture(t);
  const listen = injectListenErrors(t, contention);
  const result = await withRuntimeLock(folder, () => assert.fail('lock was not acquired'), 0);
  assert.equal(result, undefined);
  assert.equal(listen.mock.callCount(), 1);
});

test('runtime lock times out on persistent bind contention without running the action', async t => {
  const folder = fixture(t);
  const listen = injectListenErrors(t, contention);
  await assert.rejects(withRuntimeLock(folder, () => assert.fail('lock was not acquired'), 1), { code: contention });
  assert.ok(listen.mock.callCount() >= 1);
});

test('runtime lock does not retry or suppress non-contention errors', async t => {
  const folder = fixture(t);
  const listen = injectListenErrors(t, 'EACCES');
  await assert.rejects(withRuntimeLock(folder, () => assert.fail('lock was not acquired'), 0), { code: 'EACCES' });
  assert.equal(listen.mock.callCount(), 1);
});
