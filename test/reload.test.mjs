import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { signalPath } from '../src/bundle.mjs';

const root = mkdtempSync(path.join(os.tmpdir(), 'extension_reload_units_'));
process.env.EXTENSION_RELOAD_HOME = path.join(root, 'projects');
const { register, load, names } = await import('../src/project.mjs');
const { reload } = await import('../src/reload.mjs');
const { status } = await import('../src/status.mjs');

function createSource(name, worker = true) {
  const folder = path.join(root, name);
  mkdirSync(folder);
  const manifest = { name, version: '1.0', manifest_version: 3 };
  if (worker) {
    manifest.background = { service_worker: 'main.js' };
    writeFileSync(path.join(folder, 'main.js'), 'const label = 1;');
  }
  writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify(manifest));
  return folder;
}
function readSignal(target) {
  return JSON.parse(readFileSync(path.join(target.extension, signalPath), 'utf8'));
}
async function waitSignal(target) {
  for (let i = 0; i < 100; i++) {
    const signal = readSignal(target);
    if (signal.port) return signal;
    await delay(10);
  }
  assert.fail('没有收到本地请求');
}
async function receipt(target, signal, profile, overrides = {}, origin = 'chrome-extension://' + target.id) {
  const { build, version } = load(target.name).current;
  return fetch('http://127.0.0.1:' + signal.port + '/receipt', {
    method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: origin },
    body: JSON.stringify({ build, version, id: target.id, profile, nonce: signal.nonce, boot: randomUUID(), ...overrides }),
  });
}

test('拒绝路径、保留名称及未登记项目', async () => {
  for (const name of ['../x', 'C:/tmp', 'con', 'a.b', 'COM1', '']) {
    await assert.rejects(reload(name), { code: 'INVALID_NAME' });
  }
  await assert.rejects(reload('absent'), { code: 'NOT_REGISTERED' });
});

test('无后台的 MV3 扩展也有独立入口，原文件和配置保持原样', () => {
  const source = createSource('popup', false);
  const original = readFileSync(path.join(source, 'manifest.json'));
  for (const file of ['.env', 'dev.key', 'local.pem']) writeFileSync(path.join(source, file), 'omit');
  const target = register('popup', source);
  const manifest = JSON.parse(readFileSync(path.join(target.extension, 'manifest.json')));
  assert.ok(existsSync(path.join(target.extension, manifest.background.service_worker)));
  assert.equal(manifest.permissions.includes('tabs'), false);
  assert.deepEqual(original, readFileSync(path.join(source, 'manifest.json')));
  for (const file of ['.env', 'dev.key', 'local.pem']) assert.equal(existsSync(path.join(target.extension, file)), false);
  assert.ok(names().includes('popup'));
  assert.throws(() => register('popup', source), { code: 'ALREADY_REGISTERED' });
  assert.throws(() => register('nested', target.extension), { code: 'UNSAFE_PATH' });
});

test('拒绝损坏的后台与旧清单，保留之前可用的构建', async () => {
  const source = createSource('invalid');
  register('invalid', source);
  const initial = load('invalid').current.build;
  writeFileSync(path.join(source, 'main.js'), 'function {');
  await assert.rejects(reload('invalid'), { code: 'INVALID_SOURCE' });
  writeFileSync(path.join(source, 'manifest.json'), '{"name":"test","version":"1","manifest_version":2}');
  await assert.rejects(reload('invalid'), { code: 'INVALID_SOURCE' });
  assert.equal(load('invalid').current.build, initial);
});

test('离线、取消和并发不会替换目录，释放本地端口与锁', async () => {
  register('offline', createSource('offline'));
  const target = load('offline');
  const controller = new AbortController();
  const first = reload('offline', { signal: controller.signal, timeoutMs: 2000 });
  const signal = await waitSignal(target);
  try {
    await assert.rejects(reload('offline', { timeoutMs: 100 }), { code: 'BUSY' });
    await assert.rejects(status('offline'), { code: 'BUSY' });
  }
  finally {
    controller.abort();
    await assert.rejects(first, { code: 'CANCELLED' });
  }
  await assert.rejects(receipt(target, signal, randomUUID()));
  await assert.rejects(reload('offline', { timeoutMs: 150 }), (error) =>
    error.code === 'OFFLINE' && error.message.includes('[DEV offline]') && error.message.includes(target.id));
  assert.deepEqual(readSignal(target), {});
  assert.equal(load('offline').current.build, target.current.build);
});

test('错误来源、旧回执、不同配置和同一后台无法确认，断线后只核实原更新', async () => {
  const source = createSource('recover');
  register('recover', source);
  const target = load('recover');
  const profile = randomUUID();
  const boot = randomUUID();
  const first = reload(target.name, { timeoutMs: 5000 });
  const expected = assert.rejects(first, (error) =>
    error.code === 'UNCONFIRMED' && error.message.includes('9.1') && error.message.includes(target.current.version));
  const signal = await waitSignal(target);
  assert.equal((await receipt(target, signal, profile, {}, 'http://127.0.0.1')).status, 403);
  assert.equal((await receipt(target, signal, profile, { nonce: 'old' })).status, 403);
  assert.equal(load(target.name).current.build, target.current.build);
  const directed = await receipt(target, signal, profile, { boot });
  assert.equal((await directed.json()).action, 'reload');
  assert.equal((await receipt(target, signal, randomUUID())).status, 403);
  for (const data of [{ boot }, { build: target.current.build }, { version: '9.1' }]) {
    assert.equal((await (await receipt(target, signal, profile, data)).json()).action, 'wait');
  }
  await expected;
  const pending = load(target.name).current.build;
  writeFileSync(path.join(source, 'main.js'), 'const label = 2;');
  const beforeRecovery = await status(target.name);
  assert.equal(beforeRecovery.recordedBrowserState, 'pending');
  assert.equal(beforeRecovery.copy.build, pending);
  assert.equal(beforeRecovery.sourceChanged, true);
  const second = reload(target.name, { timeoutMs: 5000 });
  const fresh = await waitSignal(target);
  assert.notEqual(fresh.nonce, signal.nonce);
  const response = await receipt(target, fresh, profile);
  assert.equal(response.status, 200);
  const result = await second;
  assert.equal(result.status, 'confirmed_previous');
  assert.equal(result.build, pending);
  assert.equal(load(target.name).current.build, pending);
  assert.deepEqual(readSignal(target), {});
  const afterRecovery = await status(target.name);
  assert.equal(afterRecovery.recordedBrowserState, 'confirmed');
  assert.equal(afterRecovery.copy.build, pending);
  assert.equal(afterRecovery.sourceChanged, true);
});

test('状态命令可发现同版本源码改动，不写入开发副本或浏览器状态', async () => {
  const source = createSource('inspect');
  const target = register('inspect', source);
  const initial = await status('inspect');
  assert.equal(initial.recordedBrowserState, 'unrecorded');
  assert.equal(initial.sourceChanged, false);
  writeFileSync(path.join(source, 'main.js'), 'const label = 2;');
  const cli = path.resolve(import.meta.dirname, '../src/cli.mjs');
  const changed = JSON.parse(execFileSync(process.execPath, [cli, 'status', 'inspect'], { encoding: 'utf8' }));
  assert.equal(changed.source.version, changed.copy.version);
  assert.equal(changed.sourceChanged, true);
  assert.deepEqual(changed.copy, initial.copy);
  assert.equal(changed.recordedBrowserState, 'unrecorded');
  assert.equal(existsSync(load('inspect').statePath), false);
  assert.deepEqual(readSignal(target), {});

  writeFileSync(path.join(source, 'main.js'), 'function {');
  const invalid = await status('inspect');
  assert.equal(invalid.source.code, 'INVALID_SOURCE');
  assert.equal(invalid.sourceChanged, null);
  assert.deepEqual(invalid.copy, initial.copy);
});

test('状态查询不还原缺失的开发目录', async () => {
  const target = register('missingcopy', createSource('missingcopy'));
  const { root } = load(target.project);
  const previous = path.join(root, 'previous');
  renameSync(target.extension, previous);
  await assert.rejects(status(target.project), { code: 'COPY_RECOVERY_NEEDED' });
  assert.equal(existsSync(target.extension), false);
  assert.equal(existsSync(previous), true);
});

test('旧副本混入未知文件时保留原件并拒绝覆盖', async () => {
  register('guard', createSource('guard'));
  const target = load('guard');
  const profile = randomUUID();
  const first = reload(target.name, { timeoutMs: 3000 });
  const signal = await waitSignal(target);
  await receipt(target, signal, profile);
  await receipt(target, signal, profile);
  assert.equal((await first).status, 'reloaded');
  const keep = path.join(target.root, 'previous', 'extra.txt');
  writeFileSync(keep, 'keep');
  const fail = assert.rejects(reload(target.name, { timeoutMs: 3000 }), { code: 'UNMANAGED_FILES' });
  const next = await waitSignal(target);
  await receipt(target, next, profile).catch(() => undefined);
  await fail;
  assert.equal(readFileSync(keep, 'utf8'), 'keep');
});
