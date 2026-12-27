import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ProcessGroup, withinTime } from './processes.mjs';
import { WINDOWS } from './platform.mjs';

const secret = () => randomBytes(32).toString('hex');

// A child binds port zero before advertising its address. Never probe a preferred
// port and assume that an existing listener is our service.
async function launch(group, executable, env, token, preferred = 0) {
  const child = group.spawn(executable, [], {
    cwd: path.dirname(executable), stopOnStdinClose: true,
    // No inherited provider settings, model keys, user directories or proxy.
    env: { SystemRoot: process.env.SystemRoot, LP_WATCH_STDIN: '1', LP_PORT: String(preferred), ...env },
  });
  child.stdin.on('error', () => {}); // the child may die during startup
  const ready = async () => {
    let text = '';
    while (!text.includes('\n') && text.length < 256) {
      const [part] = await once(child.stdout, 'data');
      text += part.toString();
    }
    const { port } = JSON.parse(text.split('\n')[0]);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || (preferred && port !== preferred)) {
      throw new Error('Invalid port');
    }
    const id = randomBytes(16).toString('hex');
    const response = await fetch(`http://127.0.0.1:${port}/health/ready`, {
      redirect: 'error', signal: AbortSignal.timeout(2500),
      headers: { Authorization: 'Bearer ' + token, 'X-Learning-Version': '1', 'X-Request-ID': id },
    });
    const check = await response.json();
    if (!response.ok || check.version !== '1' || check.request_id !== id
      || !check.capabilities?.includes('linear.sample')) throw new Error('Incompatible service');
    return { child, port };
  };
  return withinTime(Promise.race([
    ready(), child.done.then(() => { throw new Error('Service exited'); }),
  ]), 6000, 'Startup timeout');
}

export class LearningServices {
  constructor(log = () => {}) {
    this.log = log;
    this.token = secret();
    this.restarts = 0;
  }

  async start(root) {
    if (this.closed) return {};
    const group = this.group = new ProcessGroup(this.log);
    const compute = secret();
    const ext = WINDOWS ? '.exe' : '';
    try {
      this.rust = await launch(group, path.join(root, 'services/compute-rs/target/debug/compute-rs' + ext),
        { COMPUTE_TOKEN: compute }, compute);
      this.go = await launch(group, path.join(root, 'services/learning-go/learning-go' + ext),
        { COMPUTE_TOKEN: compute, COMPUTE_PORT: String(this.rust.port), LEARNING_TOKEN: this.token },
        this.token, this.port);
      this.port = this.go.port;
      this.log('[learnpilot] linear.sample ready v1\n');
      void Promise.race([this.go.child.done, this.rust.child.done]).then(async () => {
        if (this.closed || group.stopping) return;
        this.log('[learnpilot] calculation unavailable\n');
        await group.stop();
        // Keep the adapter endpoint stable for an open reader.
        await delay(2000);
        if (!this.closed && this.group === group && ++this.restarts <= 3) await this.start(root);
      });
      return { LEARNING_TOKEN: this.token, LEARNING_PORT: String(this.port) };
    } catch {
      await group.stop();
      this.log('[learnpilot] reading only: calculation unavailable\n');
      return {};
    }
  }

  async stop() {
    this.closed = true;
    await this.group?.stop();
  }
}
