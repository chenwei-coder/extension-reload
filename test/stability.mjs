import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** 为本轮样例增加只写入固定标记的内容脚本，验证已打开标签页的实际行为。 */
export function prepareContentProbe(manifest, source) {
  manifest.content_scripts = [{ matches: ['http://127.0.0.1/*'], js: ['marker.js'], run_at: 'document_end' }];
  writeMarker(source, 'before');
}

function writeMarker(source, value) {
  writeFileSync(path.join(source, 'marker.js'), 'document.documentElement.dataset.marker = ' + JSON.stringify(value) + ';');
}

function readState(project) {
  const folder = path.dirname(project.extension);
  return JSON.parse(readFileSync(path.join(folder, 'browser.json'), 'utf8'));
}

async function checkPage(page, value) {
  await page.locator('html[data-marker="' + value + '"]').waitFor({ state: 'attached', timeout: 5000 });
}

async function verifyExistingTab({ context, source, first, update }) {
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
    await checkPage(page, 'before');
    writeMarker(source, 'after');
    const original = await update(first, '1.0.1', 'fourth', 'mcp');
    await checkPage(page, 'before');
    const repeated = await update(first, '1.0.1', 'fourth', 'mcp');
    assert.equal(repeated.sourceSha256, original.sourceSha256);
    assert.notEqual(repeated.build, original.build);
    await checkPage(page, 'before');
    await page.reload();
    await checkPage(page, 'after');
    console.log(JSON.stringify({ existingTab: 'before', afterPageReload: 'after', repeatedReloads: 2 }));
  } finally {
    await page.close();
    local.closeAllConnections();
    await new Promise((resolve) => local.close(resolve));
  }
}

async function verifySwitch({ context, first, second, edge, env, update, change, checkTitle }) {
  // 只在一次性样例的旧后台模拟一次重载未生效。其余请求、文件切换、回执和开关均为实际操作。
  process.env.EXTENSION_RELOAD_HOME = env.EXTENSION_RELOAD_HOME;
  const { reload } = await import('../src/reload.mjs');
  const old = await checkTitle(first, 'fourth');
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
    change('recovered', '1.0.1');
    const start = Date.now();
    await assert.rejects(reload(first.project, { timeoutMs: 5000 }), { code: 'UNCONFIRMED' });
    const pending = readState(first);
    assert.ok(pending.pending?.build);
    assert.notEqual(pending.pending.build, before.confirmed);
    for (let i = 0; i < 2; i++) {
      await assert.rejects(reload(first.project, { timeoutMs: 1400 }), { code: 'UNCONFIRMED' });
      assert.deepEqual(readState(first), pending);
    }
    assert.equal(await old.evaluate(() => globalThis.ignoredReloads), 1);
    await checkTitle(first, 'fourth');
    const closed = new Promise((resolve) => old.once('close', resolve));
    await switched(false);
    await Promise.race([closed, delay(4000, null, { ref: false }).then(() => assert.fail('旧后台未退出'))]);
    await switched(true);
    await checkTitle(first, 'recovered');
    const result = await update(first, '1.0.1', 'recovered', 'mcp', 'confirmed_previous');
    assert.equal(result.build, pending.pending.build);
    assert.equal(readState(first).profile, before.profile);
    assert.deepEqual(readState(second), originalSecond);
    console.log(JSON.stringify({ view, interrupted: 1, rechecks: 2, toggleRecoveryMs: Date.now() - start }));
    const current = readState(first);
    await switched(false);
    await assert.rejects(reload(first.project, { timeoutMs: 900 }), { code: 'OFFLINE' });
    assert.deepEqual(readState(first), current);
    await switched(true);
    await checkTitle(first, 'recovered');
    change('online', '1.0.1');
    await update(first, '1.0.1', 'online', 'cli');
    await checkTitle(second, 'again');
    console.log(JSON.stringify({ offline: 'OFFLINE', toggleCycles: 2, restored: true }));
  } finally { await manager.close(); }
}

/** 同一 MCP 客户端并行更新两个项目，每轮核对实际代码和持久化的构建标识。 */
async function verifyCycles({ first, second, change, label, update }) {
  const samples = [];
  const started = Date.now();
  const initial = [readState(first).profile, readState(second).profile];
  for (let index = 1; index <= 16; index++) {
    const a = 'cycle-a-' + index;
    const b = 'cycle-b-' + index;
    change(a, '1.0.1');
    writeFileSync(label, 'export const label = ' + JSON.stringify(b) + ';');
    const results = await Promise.allSettled([
      update(first, '1.0.1', a, 'mcp'), update(second, '2.0.0', b, 'mcp'),
    ]);
    for (const [slot, result] of results.entries()) {
      if (result.status === 'rejected') throw result.reason;
      const item = result.value;
      const state = readState([first, second][slot]);
      assert.equal(state.confirmed, item.build);
      assert.equal(state.profile, initial[slot]);
      assert.equal(state.pending, undefined);
      samples.push(item.elapsedMs);
    }
  }
  samples.sort((a, b) => a - b);
  console.log(JSON.stringify({ simultaneousPairs: 16, total: samples.length, min: samples[0],
    median: (samples[15] + samples[16]) / 2, p95: samples[30], max: samples.at(-1), elapsedMs: Date.now() - started }));
}

/** 仅在新建的测试配置中执行，网页和开关均限定为本轮样例。 */
export async function verifyStability(fixture) {
  await verifyExistingTab(fixture);
  await verifySwitch(fixture);
  await verifyCycles(fixture);
}
