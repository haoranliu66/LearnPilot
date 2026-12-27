// Run with Node for local Web or with Electron for an isolated native window.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceRuntime } from '../apps/desktop/src/runtime.mjs';
import { WINDOWS } from '../apps/desktop/src/platform.mjs';

export const sourcePath = fileURLToPath(new URL('../', import.meta.url));
const home = path.resolve(process.env.LEARNPILOT_HOME || path.join(os.homedir(), '.learnpilot-s01'));
const desktop = !!process.versions.electron;

export async function startPilot(runtime, runtimeHome = path.join(home, 'workspace')) {
  // Webpack needs its staged source and the resolved node_modules on one volume.
  const parent = path.join(sourcePath, '.learnpilot-bin');
  await mkdir(parent, { recursive: true });
  const cache = await mkdtemp(path.join(parent, 'web-'));
  const stop = runtime.stop.bind(runtime);
  runtime.stop = async () => {
    await stop();
    if (path.dirname(cache) === parent && /^web-[a-zA-Z0-9]{6}$/.test(path.basename(cache))) {
      await rm(cache, { recursive: true, force: true, maxRetries: 3 });
    }
  };
  await runtime.start({
    schemaVersion: 1, mode: 'source', sourcePath, runtimeHome,
    pythonPath: path.join(sourcePath, WINDOWS ? '.venv/Scripts/python.exe' : '.venv/bin/python'),
    nodePath: desktop ? process.env.LEARNPILOT_NODE : process.execPath,
  }, cache);
  if (runtime.state.phase !== 'ready') throw new Error(runtime.state.message || 'Start cancelled');
  return runtime.state.url;
}

async function main() {
  const shell = desktop ? await import('electron') : null;
  const runtime = new SourceRuntime({
    learnPilot: true,
    studentLayout: process.argv.includes('--student-layout'),
    log(chunk) {
      const line = chunk.toString().trim();
      if (line.startsWith('[learnpilot]') || (line.startsWith('{') && line.includes('"elapsed_us"'))) console.log(line);

    },
  });
  let stopping = false;
  const finish = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    await runtime.stop();
    if (shell) shell.app.exit(code);
    else process.exit(code);
  };
  process.on('SIGINT', () => void finish());
  process.on('SIGTERM', () => void finish());
  runtime.on('status', state => {
    if (state.step) console.log('[learnpilot]', state.step);
    if (state.phase === 'error') { console.error(state.message); void finish(1); }
  });
  if (shell) {
    shell.app.setPath('userData', path.join(home, 'desktop'));
    shell.app.on('before-quit', event => {
      if (!stopping) { event.preventDefault(); void finish(); }
    });
    await shell.app.whenReady();
  }
  try {
    const url = await startPilot(runtime);
    console.log('[learnpilot]', url);
    if (!shell) {
      // 'q' followed by Enter also provides graceful shutdown on Windows.
      process.stdin.on('data', data => { if (data.toString().trim() === 'q') void finish(); });
      return;
    }
    const window = new shell.BrowserWindow({
      width: 1360, height: 900, minWidth: 360, minHeight: 530, autoHideMenuBar: true,
      title: 'LearnPilot', show: !process.argv.includes('--headless-check'),
      webPreferences: {
        offscreen: process.argv.includes('--headless-check'),
        backgroundThrottling: !process.argv.includes('--headless-check'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, target) => {
      if (new URL(target).origin !== new URL(url).origin) event.preventDefault();
    });
    window.on('closed', () => void finish());
    await window.loadURL(url);
  } catch (err) {
    console.error(err.message);
    await finish(1);
  }
}

if (desktop || (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))) void main();
