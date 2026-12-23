import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const CYCLE_COUNT = 20;

/** 测试样例采用三段版本号，每轮只递增末段。 */
export function nextPatch(version) {
  const [major, minor, patch] = version.split('.');
  return [major, minor, Number(patch) + 1].join('.');
}

/** 让样例内容脚本在本地页面记录标记和运行版本。 */
export function prepareContentProbe(manifest, source) {
  manifest.content_scripts = [{ matches: ['http://127.0.0.1/*'], js: ['marker.js'], run_at: 'document_end' }];
  writeMarker(source, 'before');
}

function writeMarker(source, value) {
  writeFileSync(path.join(source, 'marker.js'), [
    'document.documentElement.dataset.marker = ' + JSON.stringify(value) + ';',
    'document.documentElement.dataset.version = chrome.runtime.getManifest().version;',
  ].join('\n'));
}

function readState(project) {
  const folder = path.dirname(project.extension);
  return JSON.parse(readFileSync(path.join(folder, 'browser.json'), 'utf8'));
}

async function checkPage(page, value, version) {
  const html = page.locator('html[data-marker="' + value + '"]');
  await html.waitFor({ state: 'attached', timeout: 5000 });
  assert.equal(await html.getAttribute('data-version'), version);
}

async function withLocalPage(context, verify) {
  const local = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><title>Local test</title><main>Extension test</main>');
  });
  await new Promise((resolve, reject) => {
    local.once('error', reject);
    local.listen(0, '127.0.0.1', resolve);
  });
  const page = await context.newPage();
  try {
    await page.goto('http://127.0.0.1:' + local.address().port + '/');
    await page.bringToFront();
    assert.equal(await page.evaluate(() => document.visibilityState), 'visible');
    await verify(page);
  } finally {
    await page.close();
    local.closeAllConnections();
    await new Promise((resolve) => local.close(resolve));
  }
}

async function verifyExistingTab({ first, update }, page) {
  await checkPage(page, 'before', '1.0.1');
  writeMarker(first.source, 'after');
  const original = await update(first, '1.0.1', 'fourth', 'mcp');
  await checkPage(page, 'before', '1.0.1');
  const repeated = await update(first, '1.0.1', 'fourth', 'mcp');
  assert.equal(repeated.sourceSha256, original.sourceSha256);
  assert.notEqual(repeated.build, original.build);
  await checkPage(page, 'before', '1.0.1');
  await page.reload();
  await checkPage(page, 'after', '1.0.1');
  console.log(JSON.stringify({ existingTab: 'before', afterPageReload: 'after', repeatedReloads: 2 }));
}

async function verifySwitch({ context, first, second, edge, env, update, change, checkExtension, readExtension }) {
  // 只在一次性样例的旧后台模拟一次重载未生效。其余请求、文件切换、回执和开关均为实际操作。
  process.env.EXTENSION_RELOAD_HOME = env.EXTENSION_RELOAD_HOME;
  const { reload } = await import('../src/reload.mjs');
  const old = await checkExtension(first, '1.0.1', 'fourth');
  const before = readState(first);
  const originalSecond = readState(second);
  const manager = await context.newPage();
  try {
    await manager.goto(edge ? 'edge://extensions/' : 'chrome://extensions/');
    await manager.bringToFront();
    assert.equal(await manager.evaluate(() => document.visibilityState), 'visible');
    await manager.getByText(/DEV sample/).filter({ visible: true }).first().waitFor({ timeout: 10000 });
    const toggle = edge ? manager.locator('fluent-switch:visible').filter({ hasNotText: 'Developer mode' })
      .and(manager.locator('[aria-label*="DEV sample"]')) : manager.locator('extensions-item#' + first.id + ' #enableToggle');
    if (await toggle.count() !== 1) {
      console.log(await manager.locator('fluent-switch, cr-toggle, [role=switch], extensions-item').evaluateAll(items =>
        items.filter(el => el.getClientRects().length).map(el => [el.tagName, el.id, el.getAttribute('aria-label'),
          el.getRootNode().host?.tagName, el.getRootNode().host?.id, el.parentElement?.id, el.parentElement?.parentElement?.id])));
      console.log((await manager.locator('body').ariaSnapshot()).slice(-1300));
    }
    assert.equal(await toggle.count(), 1);
    assert.equal(await toggle.evaluate((el) => el.checked), true);
    const switched = async (enabled) => {
      assert.equal(await toggle.evaluate((el) => el.checked), !enabled);
      await toggle.click({ timeout: 5000 });
      for (let i = 0; i < 60; i++) {
        if (await toggle.evaluate((el) => el.checked) === enabled) return;
        await delay(100);
      }
      assert.fail('扩展开关没有达到预期状态');
    };
    const view = await manager.evaluate(() => [innerWidth, innerHeight, devicePixelRatio, document.visibilityState]);
    await old.evaluate(() => {
      globalThis.ignoredReloads = 0;
      chrome.runtime.reload = () => { globalThis.ignoredReloads++; };
    });
    change('recovered', '1.0.2');
    const start = Date.now();
    await assert.rejects(reload(first.project, { timeoutMs: 5000 }), { code: 'UNCONFIRMED' });
    const pending = readState(first);
    assert.ok(pending.pending?.build);
    assert.equal(pending.pending.version, '1.0.2');
    const copy = JSON.parse(readFileSync(path.join(first.extension, 'manifest.json'), 'utf8'));
    assert.equal(copy.version, '1.0.2');
    assert.notEqual(pending.pending.build, before.confirmed);
    for (let i = 0; i < 2; i++) {
      await assert.rejects(reload(first.project, { timeoutMs: 1400 }), { code: 'UNCONFIRMED' });
      assert.deepEqual(readState(first), pending);
    }
    assert.equal(await old.evaluate(() => globalThis.ignoredReloads), 1);
    await checkExtension(first, '1.0.1', 'fourth');
    const closed = once(old, 'close', { signal: AbortSignal.timeout(10000) });
    await switched(false);
    await closed;
    await switched(true);
    const enabled = await readExtension(first);
    console.log(JSON.stringify({ afterEnable: enabled.version, title: enabled.title, target: copy.version }));
    if (enabled.version !== copy.version) {
      // 重新启用可能只更新脚本而保留旧清单。确认工具拒收旧版本后，测试才单独触发一次自重载。
      assert.equal(enabled.version, '1.0.1');
      await assert.rejects(reload(first.project, { timeoutMs: 2400 }), (error) =>
        error.code === 'UNCONFIRMED' && error.message.includes(enabled.version) && error.message.includes(copy.version));
      assert.deepEqual(readState(first), pending);
      const stopped = once(enabled.worker, 'close', { signal: AbortSignal.timeout(10000) });
      await enabled.worker.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 100); });
      await stopped;
    }
    await checkExtension(first, '1.0.2', 'recovered');
    const result = await update(first, '1.0.2', 'recovered', 'mcp', 'confirmed_previous');
    assert.equal(result.build, pending.pending.build);
    assert.equal(readState(first).profile, before.profile);
    assert.deepEqual(readState(second), originalSecond);
    console.log(JSON.stringify({ view, interrupted: 1, explicitReload: enabled.version !== copy.version,
      recoveryMs: Date.now() - start }));
    const current = readState(first);
    await switched(false);
    await assert.rejects(reload(first.project, { timeoutMs: 900 }), { code: 'OFFLINE' });
    assert.deepEqual(readState(first), current);
    await switched(true);
    await checkExtension(first, '1.0.2', 'recovered');
    change('online', '1.0.2');
    await update(first, '1.0.2', 'online', 'cli');
    await checkExtension(second, '2.0.0', 'again');
    console.log(JSON.stringify({ offline: 'OFFLINE', toggleCycles: 2, restored: true }));
  } finally { await manager.close(); }
}

/** 每个扩展分别连续升版，回执与浏览器实测一致后才累计。 */
async function verifyCycles({ first, second, change, changeCounter, update }, page) {
  const projects = [first, second];
  const versions = ['1.0.2', '2.0.0'];
  const profiles = projects.map((project) => readState(project).profile);
  const passed = [0, 0];
  const samples = [];
  const started = Date.now();
  for (let index = 1; index <= CYCLE_COUNT; index++) {
    const targets = versions.map(nextPatch);
    const titles = ['cycle-a-' + index, 'cycle-b-' + index];
    change(titles[0], targets[0]);
    changeCounter(titles[1], targets[1]);
    const results = await Promise.allSettled(projects.map((project, slot) =>
      update(project, targets[slot], titles[slot], 'mcp')));
    for (const [slot, result] of results.entries()) {
      if (result.status === 'rejected') throw result.reason;
      const item = result.value;
      assert.equal(item.status, 'reloaded');
      assert.equal(item.previous, versions[slot]);
      assert.notEqual(item.version, item.previous);
      const state = readState(projects[slot]);
      assert.equal(state.confirmed, item.build);
      assert.equal(state.profile, profiles[slot]);
      assert.equal(state.pending, undefined);
      samples.push(item.elapsedMs);
      passed[slot]++;
    }
    // 页面只做辅助验证。刷新前保留上轮标记，刷新后由新内容脚本读出运行版本。
    await checkPage(page, 'after', versions[0]);
    await page.reload();
    await checkPage(page, 'after', targets[0]);
    versions[0] = targets[0];
    versions[1] = targets[1];
  }
  for (const count of passed) {
    assert.equal(count, CYCLE_COUNT);
    assert.ok(count >= 20, '每个测试扩展须连续通过至少 20 次版本升级');
  }
  samples.sort((a, b) => a - b);
  const p95Index = Math.ceil(samples.length * 0.95) - 1;
  const middle = samples.length / 2;
  console.log(JSON.stringify({ simultaneousPairs: CYCLE_COUNT, passed, versions, total: samples.length,
    pageRefreshes: CYCLE_COUNT, min: samples[0], median: (samples[middle - 1] + samples[middle]) / 2,
    p95: samples[p95Index], max: samples.at(-1), elapsedMs: Date.now() - started }));
}

/** 仅在新建的测试配置中执行，网页和开关均限定为本轮样例。 */
export async function verifyStability(fixture) {
  await withLocalPage(fixture.context, async (page) => {
    await verifyExistingTab(fixture, page);
    await verifySwitch(fixture);
    await page.reload();
    await verifyCycles(fixture, page);
  });
}
