import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { nextPatch, prepareContentProbe, verifyStability } from './stability.mjs';

// 只在一次性测试配置中装入两个独立扩展，测试进程退出时由 Playwright 关闭浏览器。
const root = mkdtempSync(path.join(tmpdir(), 'extension_reload_check_'));
const source = path.join(root, '示例 源码');
const other = path.join(root, 'module');
const runner = path.resolve(import.meta.dirname, '../src');
const env = { ...process.env, EXTENSION_RELOAD_HOME: path.join(root, 'projects') };
const exe = process.env.EXTENSION_RELOAD_BROWSER || chromium.executablePath();
const execute = promisify(execFile);
// 在另一个工作目录中按 Codex 已登记的命令启动 MCP，测试目录仍独立。
async function transport() {
  let command = process.execPath;
  let args = [path.join(runner, 'mcp.mjs')];
  if (process.argv.includes('--codex')) {
    const info = await execute('codex', ['mcp', 'get', 'extension_reload', '--json'], { windowsHide: true });
    const config = JSON.parse(info.stdout);
    assert.equal(config.enabled, true);
    assert.equal(config.transport.type, 'stdio');
    assert.equal(path.resolve(config.transport.command), path.resolve(command));
    assert.deepEqual(config.transport.args.map((arg) => path.resolve(arg)), args);
    command = config.transport.command;
    args = config.transport.args;
  }
  return new StdioClientTransport({ command, args, env, cwd: root });
}
assert.ok(existsSync(exe), '请为 EXTENSION_RELOAD_BROWSER 指定浏览器路径');
mkdirSync(source);
mkdirSync(path.join(other, 'worker'), { recursive: true });
const initial = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../example/manifest.json')));
const stability = process.argv.includes('--stability');
if (stability) prepareContentProbe(initial, source);
function change(title, version) {
  writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({ ...initial, version }));
  writeFileSync(path.join(source, 'background.js'), 'chrome.action.setTitle({title:' + JSON.stringify(title) + '});');
}
async function cli(...args) {
  const result = await execute(process.execPath, [path.join(runner, 'cli.mjs'), ...args],
    { env, windowsHide: true, timeout: 58000 });
  return JSON.parse(result.stdout);
}
change('first', '1.0.0');
writeFileSync(path.join(other, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Local counter',
  version: '2.0.0', action: {}, background: { type: 'module', service_worker: 'worker/main.js' },
  permissions: ['declarativeNetRequest'],
  declarative_net_request: { rule_resources: [{ id: 'local', enabled: true, path: 'rules.json' }] } }));
writeFileSync(path.join(other, 'rules.json'), JSON.stringify([{ id: 1, action: { type: 'block' },
  condition: { urlFilter: '||example.invalid/', resourceTypes: ['image'] } }]));
writeFileSync(path.join(other, 'worker/main.js'), "import { label } from './label.js'; chrome.action.setTitle({title: label});");
const label = path.join(other, 'worker/label.js');
writeFileSync(label, "export const label = 'unchanged';");
const first = { ...await cli('register', 'sample', source), source };
const second = { ...await cli('register', 'counter', other), source: other };
assert.notEqual(first.id, second.id);
const restart = process.argv.includes('--restart');
const profile = restart ? path.join(root, 'test-profile') : '';
let context = await chromium.launchPersistentContext(profile, {
  executablePath: exe, headless: true, ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--enable-extensions', '--enable-unsafe-extension-debugging', '--no-first-run', '--disable-background-networking'],
});
const client = new Client({ name: 'extension_reload_test', version: '1.0.0' });
const builds = new Set();
const versions = new Map();
const counts = { upgrades: 0, sameVersion: 0, confirmedPrevious: 0 };

function manifestVersion(folder) {
  return JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8')).version;
}

/** 从目标后台独立读取运行版本，避免仅凭文件或回执判定升级成功。 */
async function readExtension(project) {
  const matches = (worker) => worker.url().startsWith('chrome-extension://' + project.id + '/');
  const worker = context.serviceWorkers().find(matches) ??
    await context.waitForEvent('serviceworker', { predicate: matches, timeout: 15000 });
  const runtime = await worker.evaluate(async () => ({
    id: chrome.runtime.id, version: chrome.runtime.getManifest().version, title: await chrome.action.getTitle({}),
  }));
  assert.equal(runtime.id, project.id);
  return { worker, ...runtime };
}

async function checkExtension(project, version, title) {
  const runtime = await readExtension(project);
  assert.equal(runtime.version, version, project.project + ' 运行版本不一致');
  assert.equal(runtime.title, title);
  return runtime.worker;
}
function changeCounter(title, version) {
  const manifestPath = path.join(other, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, version }));
  writeFileSync(label, 'export const label = ' + JSON.stringify(title) + ';');
}
async function update(project, version, title, method, status = 'reloaded') {
  const previous = versions.get(project.id) ?? project.version;
  assert.equal(manifestVersion(project.source), version);
  const before = Date.now();
  let data;
  if (method === 'cli') data = await cli('reload', project.project);
  else {
    const reply = await client.callTool({ name: 'extension_reload', arguments: { project: project.project } });
    assert.ok(!reply.isError, reply.content[0].text);
    data = JSON.parse(reply.content[0].text);
  }
  assert.equal(data.ok, true);
  assert.equal(data.project, project.project);
  assert.equal(data.status, status, JSON.stringify(data));
  assert.equal(data.id, project.id);
  assert.equal(data.version, version);
  assert.equal(manifestVersion(project.extension), version);
  assert.ok(data.build && !builds.has(data.build));
  await checkExtension(project, version, title);
  builds.add(data.build);
  if (status === 'confirmed_previous') counts.confirmedPrevious++;
  else if (version === previous) counts.sameVersion++;
  else {
    assert.equal(version, nextPatch(previous));
    counts.upgrades++;
  }
  versions.set(project.id, version);
  const elapsedMs = Date.now() - before;
  console.log(JSON.stringify({ method, project: project.project, previous, version, title, status, build: data.build, elapsedMs }));
  return { ...data, previous, elapsedMs };
}
try {
  console.log(JSON.stringify({ engine: context.browser().version(), exe, root }));
  const manager = await context.newPage();
  await manager.goto(exe.toLowerCase().includes('msedge') ? 'edge://extensions/' : 'chrome://extensions/');
  const edge = exe.toLowerCase().includes('msedge');
  if (edge) {
    const toggle = manager.locator('#dev-switch:visible').first();
    await toggle.waitFor({ timeout: 10000 });
    if (!await toggle.evaluate((el) => el.checked)) await toggle.click();
  } else {
    const devMode = manager.locator('#devMode');
    await devMode.waitFor({ timeout: 8000 });
    if (await devMode.getAttribute('aria-checked') !== 'true') await devMode.click();
  }
  const cdp = await context.browser().newBrowserCDPSession();
  for (const project of [first, second]) {
    const loaded = await cdp.send('Extensions.loadUnpacked', { path: project.extension });
    assert.equal(loaded.id, project.id);
  }
  await cdp.detach();
  await manager.close();
  if (restart) {
    await checkExtension(first, '1.0.0', 'first');
    await checkExtension(second, '2.0.0', 'unchanged');
    // 临时装载只供本次调试。先让扩展自行完成一次开发目录重载再检查重启。
    await update(first, '1.0.0', 'first', 'cli');
    await update(second, '2.0.0', 'unchanged', 'cli');
    await context.close();
    // 重启时只使用已保存的配置，无需再次装载扩展或开启扩展调试。
    context = await chromium.launchPersistentContext(profile, {
      executablePath: exe, headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    });
    console.log('浏览器已使用原测试配置重新启动');
  }
  await checkExtension(first, '1.0.0', 'first');
  const idle = await checkExtension(second, '2.0.0', 'unchanged');
  await client.connect(await transport());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['extension_reload', 'extension_reload_status']);
  for (const { project } of [first, second]) {
    assert.ok(!JSON.stringify(tools).includes(project), '工具定义不应包含本机登记的别名');
  }
  const inspection = await client.callTool({
    name: 'extension_reload_status', arguments: { project: 'sample' },
  });
  const inspected = JSON.parse(inspection.content[0].text);
  assert.equal(inspected.project, 'sample');
  assert.equal(inspected.sourceChanged, false);
  assert.equal(inspected.recordedBrowserState, restart ? 'confirmed' : 'unrecorded');
  for (const name of ['extension_reload', 'extension_reload_status']) {
    for (const args of [{ project: '../foo' }, { project: 'sample', path: 'extra' }, { project: 'absent' }]) {
      const bad = await client.callTool({ name, arguments: args });
      assert.equal(bad.isError, true);
    }
  }
  change('second', '1.0.0');
  await update(first, '1.0.0', 'second', 'cli');
  for (const title of ['third', 'fourth']) {
    change(title, '1.0.1');
    await update(first, '1.0.1', title, 'mcp');
  }
  assert.equal(await checkExtension(second, '2.0.0', 'unchanged'), idle);
  changeCounter('changed', '2.0.0');
  await update(second, '2.0.0', 'changed', 'mcp');
  changeCounter('again', '2.0.0');
  await update(second, '2.0.0', 'again', 'mcp');
  await checkExtension(first, '1.0.1', 'fourth');
  if (stability) {
    await verifyStability({ context, first, second, edge, change, changeCounter, update, checkExtension, readExtension, env });
  }
  if (process.argv.includes('--idle')) {
    console.log('等待浏览器空闲周期');
    await delay(36000);
    const idleVersion = nextPatch(versions.get(first.id));
    change('idle', idleVersion);
    await update(first, idleVersion, 'idle', 'mcp');
  }
  console.log(JSON.stringify(counts));
  console.log('PASS');
} finally {
  await client.close();
  await context.close();
}
