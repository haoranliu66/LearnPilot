import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { LearningServices } from '../src/learning-services.mjs';
import { WINDOWS } from '../src/platform.mjs';
import { availablePort } from '../src/processes.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const built = await access(path.join(root, 'services/learning-go/learning-go' + (WINDOWS ? '.exe' : ''))).then(() => true, () => false);
const options = { timeout: 25000, skip: !built && 'Build the S01 services first' };

test('S01 occupied Go port rolls back Rust and leaves the owner listening', options, async () => {
  const owner = createServer();
  owner.listen(0, '127.0.0.1');
  await once(owner, 'listening');
  const services = new LearningServices();
  try {
    services.port = owner.address().port;
    assert.notEqual(await availablePort(services.port), services.port);
    assert.deepEqual(await services.start(root), {});
    assert.equal(services.group.children.size, 0);
    assert.ok(services.rust.child.exitCode !== null || services.rust.child.signalCode);
    assert.ok(owner.listening);
  } finally { owner.close(); await services.stop(); }
});

test('S01 unexpected Rust exit restarts the pair, shutdown reclaims both', options, async () => {
  const services = new LearningServices();
  try {
    const credentials = await services.start(root);
    assert.ok(credentials.LEARNING_TOKEN && services.go.port);
    const { rust, go } = services;
    rust.child.kill();
    await rust.child.done;
    for (let i=0; i<120 && services.go === go; i++) await delay(100);
    assert.notEqual(services.go.child.pid, go.child.pid);
    assert.notEqual(services.rust.child.pid, rust.child.pid);
    assert.equal(services.go.port, go.port);
    assert.ok(go.child.exitCode !== null || go.child.signalCode);
  } finally { await services.stop(); }
  assert.equal(services.group.children.size, 0);
  assert.ok(services.go.child.exitCode !== null || services.go.child.signalCode);
  assert.ok(services.rust.child.exitCode !== null || services.rust.child.signalCode);
});
