// Isolated acceptance driver. No user profile, uploaded books, providers or grades.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
import { startPilot, sourcePath } from './learnpilot.mjs';
import { SourceRuntime } from '../apps/desktop/src/runtime.mjs';
import { probe } from '../apps/desktop/src/processes.mjs';

const requireWeb = createRequire(path.join(sourcePath, 'web/package.json'));
const { chromium, _electron } = requireWeb('playwright');
const { expect } = requireWeb('@playwright/test');
const destination = path.resolve(process.argv[2]);
const desktop = process.argv.includes('--desktop');
const defaultUI = process.argv.includes('--default-ui');
const target = (desktop ? 'desktop' : 'web') + (defaultUI ? '-deeptutor' : '');
const output = name => path.join(destination, target + '-' + name);
const tmp = await mkdtemp(path.join(os.tmpdir(), 'learnpilot-test-'));
await mkdir(destination, { recursive: true });
const events = [], timings = [], errors = [], steps = [], requests = [];
let runtime, electron, browser, page, url;
function log(chunk) {
  for (const line of chunk.toString().trim().split(/\r?\n/)) {
    if (line.startsWith('[learnpilot]')) events.push(line);
    if (line.startsWith('{') && line.includes('"elapsed_us"')) {
      try {
        const {service, request_id, elapsed_us, status} = JSON.parse(line);
        if (['deeptutor', 'go', 'rust'].includes(service) && /^[a-f0-9]{32}$/.test(request_id))
          timings.push({service, request_id, elapsed_us, status});
      } catch { /* Only structured metrics enter the evidence file. */ }
    }
  }
}
const done = (check, result = true) => {
  console.log(target, check, result);
  steps.push({check, result});
};
const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
async function shot(name) {
  const file = output(name + '.png');
  if (!desktop) return page.screenshot({ path: file, animations: 'disabled' });
  // Capture from the native render surface even when the test window is hidden.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const bytes = await electron.evaluate(async ({ BrowserWindow }) => {
    const surface = BrowserWindow.getAllWindows()[0].webContents;
    surface.invalidate();
    await new Promise(resolve => setTimeout(resolve, 350));
    const image = await surface.capturePage();
    return image.toPNG().toString('base64');
  });
  assert.ok(bytes.length > 8192);
  await writeFile(file, Buffer.from(bytes, 'base64'));
}
const reader = () => page.locator('.dt-reader-scroll');
const position = async () => reader().evaluate(root => {
  const node = root.querySelector('[data-reader-unit="2"]');
  const area = node.getBoundingClientRect();
  return { width: area.width, scrollTop: root.scrollTop, fraction: (root.getBoundingClientRect().top-area.top)/area.height };
});
const isPage = async n => {
  await expect(page.locator('output[aria-label="PDF 页序"]')).toHaveText(n + ' / 2', {timeout:15000});
  await expect(page.locator('[data-reader-unit="' + n + '"] canvas').first()).toBeVisible();
};
async function table(name, values, expected) {
  const receive = page.waitForResponse(r => r.url().endsWith('/guide/next') && r.request().method() === 'POST');
  await button(name).click();
  const response = await receive;
  assert.equal(response.status(), 200);
  const {request_id, event} = await response.json();
  assert.deepEqual(event.metadata.points, expected);
  await expect(page.locator('table[aria-label="函数数表"] td')).toHaveText(expected.flatMap(p => [String(p.x),String(p.y)]));
  done('DeepTutor → Go → Rust', {request_id, values, points: expected});
  return request_id;
}

try {
  if (desktop) {
    const requireShell = createRequire(path.join(sourcePath, 'apps/desktop/package.json'));
    electron = await _electron.launch({
      executablePath: requireShell('electron'), cwd: sourcePath,
      args: [path.join(sourcePath,'scripts/learnpilot.mjs'), '--headless-check', ...(defaultUI ? [] : ['--student-layout'])],
      env: {...process.env, LEARNPILOT_NODE: process.execPath, LEARNPILOT_HOME: tmp}, timeout: 100000,
    });
    electron.process().stdout.on('data', log);
    page = await electron.firstWindow({timeout:160000});
    await page.waitForURL(defaultUI ? '**/chat' : '**/learning', {timeout:60000});
    url = page.url();
    done('Electron', await electron.evaluate(() => process.versions.electron));
  } else {
    runtime = new SourceRuntime({learnPilot:true, studentLayout:!defaultUI, log});
    runtime.on('status', state => { if (state.step) log('[learnpilot] ' + state.step); });
    url = await startPilot(runtime, path.join(tmp, 'workspace'));
    assert.equal(runtime.state.phase,'ready');
    assert.ok(runtime.services.go?.port && runtime.services.rust?.port);
    done('cold start', { web: url, backend: runtime.state.backendURL, go: runtime.services.go.port, rust: runtime.services.rust.port });
    browser = await chromium.launch({channel:'msedge', headless:true, chromiumSandbox:true});
    page = await browser.newPage({viewport:{width:1360, height:900}});
    done('Edge', browser.version());
  }
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => errors.push(e.name));
  page.on('request', r => {
    if (!/^https?:/.test(r.url())) return;
    const u = new URL(r.url());
    requests.push({origin:u.origin, path:u.pathname});
  });
  if (!desktop) await page.goto(defaultUI ? new URL('/', url).href : url, {waitUntil:'domcontentloaded'});
  if (defaultUI) await checkDeepTutor();
  else await checkStudent();
} catch (e) {
  if (page) await page.screenshot({path:path.join(tmp, 'failed.png'), timeout:3000}).catch(()=>{});
  throw e;
} finally {
  if (browser) await browser.close();
  if (electron) await electron.close();
  if (runtime) await runtime.stop();
  if (url) {
    const stopped = !await probe(url);
    done('Web stopped', stopped);
    if (!stopped) process.exitCode = 1;
  }
  await writeFile(output('acceptance.json'),JSON.stringify({steps,events,timings,errors},null,2)+'\n');
}

async function checkDeepTutor() {
  assert.equal(new URL(url).pathname, '/chat');
  const ready = await page.request.get(new URL('/api/learnpilot/v1/health/ready', url).href);
  assert.equal(ready.status(), 200);
  for (const route of ['/chat', '/learning']) {
    if (route === '/learning') {
      await page.goto(new URL(route, url).href, {waitUntil:'domcontentloaded', timeout:90000});
    }
    await expect(page).toHaveURL(new URL(route, url).href);
    const sidebar = page.locator('[data-desktop-shell] [data-desktop-sidebar]');
    await expect(sidebar).toBeVisible({timeout:40000});
    await expect(sidebar.locator('a[href="' + route + '"]').first()).toBeVisible();
    await expect(page.locator('[data-desktop-main]')).toBeVisible();
    await expect(page.locator('output[aria-label="PDF 页序"]')).toHaveCount(0);
    await shot(route.slice(1));
    done('DeepTutor workspace ' + route);
  }
  assert.deepEqual(errors, []);
}

async function checkStudent() {
  await page.evaluate(() => window.addEventListener('learnpilot:viewport', e => { window.lastAnchor = e.detail; }));
  await isPage(1);
  await expect(page.locator('[data-reader-unit="1"]')).toContainText('从数表读变化');
  await expect(page.locator('nav button')).toHaveCount(2);
  const first = await table('生成数表',{k:-2,b:4,xs:[0,2]},[{x:0,y:4},{x:2,y:0}]);
  await shot('guide');
  const separator = page.getByRole('separator', {name:'调整导学助手宽度'});
  const old = Number(await separator.getAttribute('aria-valuenow'));
  const bounds = await separator.boundingBox();
  await page.mouse.move(bounds.x+2, bounds.y+90);
  await page.mouse.down(); await page.mouse.move(bounds.x-38,bounds.y+90,{steps:4}); await page.mouse.up();
  await expect(separator).toHaveAttribute('aria-valuenow',String(old+40));
  done('drag', [old,old+40]);
  await button('下一页').click();
  await isPage(2);
  const before = await position();
  await button('放大').click();
  await expect.poll(async()=> (await position()).width).toBeGreaterThan(before.width);
  await isPage(2);
  await button('收起导学助手').click();
  await expect(page.locator('.dt-reading-companion')).toBeHidden();
  await isPage(2);
  await shot('collapsed');
  await button('展开导学助手').click();
  await isPage(2);
  await reader().evaluate(root=>root.scrollBy(0,100));
  await expect.poll(async () => {
    const pos = await position();
    const anchor = await page.evaluate(() => window.lastAnchor);
    return anchor?.pdf_page === 2 && Math.abs(anchor.scroll_fraction - Math.max(0, pos.fraction)) < 0.002;
  }).toBe(true);
  const from = await position();
  const anchor = await page.evaluate(()=>window.lastAnchor);
  assert.ok(anchor.pdf_page===2 && anchor.scroll_fraction>=0 && anchor.scroll_fraction<=1 && anchor.zoom>0);
  await button('带着这一步去答疑').click();
  await page.locator('textarea').fill('代入 x 后，我不确定负号应该怎样处理。');
  await expect(page.getByRole('heading', {name:'你卡在哪一步？'})).toBeVisible();
  await shot('help');
  await button(/回到原页/).click();
  await isPage(2);
  const to = await position();
  assert.ok(Math.abs(from.scrollTop-to.scrollTop)<2 && from.width===to.width);
  await button('错题答疑').click();
  await expect(page.locator('textarea')).toHaveValue(/负号/);
  await button('按教材导学').click();
  await isPage(2);
  done('page, zoom, collapse, draft and return', {initialWidth:before.width,from,to,anchor});
  await page.getByLabel('系数 k').fill('0.5');
  await page.getByLabel('常数 b').fill('-2');
  await page.getByLabel('取值 x').fill('-3, 0, 0.25');
  await table('生成数表',{k:0.5,b:-2,xs:[-3,0,0.25]},[{x:-3,y:-3.5},{x:0,y:-2},{x:0.25,y:-1.875}]);
  if (!desktop) {
    await button('上一页').click();
    await isPage(1);
    const rust = runtime.services.rust.child;
    rust.kill();
    await rust.done;
    await button('重新计算').click();
    await expect(page.locator('form [role=alert]')).toContainText('继续阅读');
    await button('下一页').click();
    await isPage(2);
    await shot('unavailable');
    await expect.poll(()=>runtime.services.rust.child.pid, {timeout:20000}).not.toBe(rust.pid);
    await expect.poll(async()=> (await page.request.get(new URL('/api/learnpilot/v1/health/ready',url).href)).status()).toBe(200);
    await table('重试',{k:0.5,b:-2,xs:[-3,0,0.25]},[{x:-3,y:-3.5},{x:0,y:-2},{x:0.25,y:-1.875}]);
    await isPage(2);
    done('Rust exit, reading, restart and retry');
    await button('重置缩放').click();
    await delay(550);
    await isPage(2);
    done('reset zoom stays on second page');
    for (const width of [768,360]) {
      await page.setViewportSize({width,height:730});
      await delay(400);
      await isPage(2);
      await button('展开导学助手').click();
      await expect(page.locator('.dt-reading-companion')).toBeVisible();
      await button('收起导学助手').click();
      await isPage(2);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await shot('narrow-'+width);
      done('drawer and reading at '+width);
    }
    await page.setViewportSize({width:1360,height:900});
    await page.locator('input[type=file]').setInputFiles(path.join(sourcePath, 'web/public/learnpilot/linear.pdf'));
    await expect(page.getByText('linear.pdf',{exact:true})).toBeVisible();
    await isPage(1);
    await page.context().setOffline(true);
    await button('下一页').click();
    await isPage(2);
    await expect(page.locator('[data-reader-unit="2"]')).toContainText('从表格到坐标');
    await page.context().setOffline(false);
    await button('回到样章').click();
    await isPage(1);
    done('local file, offline page 2 and return to sample');
  }
  assert.deepEqual(errors, []);
  const external = requests.filter(r => r.origin!==new URL(url).origin);
  assert.equal(external.length,0);
  assert.ok(!requests.some(r=>r.path.includes('upload')));
  done('no external HTTP or upload requests from reader');
  const trace = timings.filter(t=>t.request_id===first && t.status===200);
  assert.deepEqual(trace.map(t=>t.service).sort(),['deeptutor','go','rust']);
  done('correlated timing (microseconds)', trace);
}
