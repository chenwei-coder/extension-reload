import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { signalPath } from '../src/bundle.mjs';

process.env.EXTENSION_RELOAD_HOME = mkdtempSync(path.join(tmpdir(), 'extension_reload_request_'));
const { load, register, signalBrowser } = await import('../src/project.mjs');
const { reload } = await import('../src/reload.mjs');
const source = path.resolve(import.meta.dirname, '../example');

/** 用只允许共享读取的句柄复现 Windows 上的文件替换冲突。 */
async function withReadLock(filename, check) {
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    $file = [IO.File]::Open($env:EXTENSION_RELOAD_TEST_LOCK, 'Open', 'Read', 'Read')
    try { [Console]::WriteLine('LOCKED'); $null = [Console]::ReadLine() }
    finally { $file.Dispose() }
  `;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, EXTENSION_RELOAD_TEST_LOCK: filename },
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  const release = async () => {
    if (!child.stdin.writableEnded) child.stdin.end();
    const [code] = await exited;
    assert.equal(code, 0);
  };
  try {
    const [ready] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    assert.match(ready.toString(), /LOCKED/);
    await check(release);
  } finally { await release(); }
}

const windowsOnly = { skip: process.platform !== 'win32' };
const temporaryFiles = (project) => readdirSync(project.root).filter((name) => /^request\.[\w-]+\.tmp$/.test(name));

test('请求文件短暂占用解除后完成写入，副本中不留临时文件', windowsOnly, async () => {
  register('shortlock', source);
  const project = load('shortlock');
  const filename = path.join(project.extension, signalPath);
  await withReadLock(filename, async (release) => {
    const next = { port: 12345 };
    const update = signalBrowser(project, next);
    try {
      for (let i = 0; i < 50 && temporaryFiles(project).length === 0; i++) await delay(5);
      assert.equal(temporaryFiles(project).length, 1);
      await delay(80);
      assert.deepEqual(JSON.parse(readFileSync(filename, 'utf8')), {});
    } finally { await release(); await update; }
    assert.deepEqual(JSON.parse(readFileSync(filename, 'utf8')), next);
    assert.deepEqual(temporaryFiles(project), []);
  });
});

test('请求文件持续占用时返回明确错误并保留原请求', windowsOnly, async () => {
  register('longlock', source);
  const project = load('longlock');
  const filename = path.join(project.extension, signalPath);
  await withReadLock(filename, async () => {
    await assert.rejects(reload(project.name, { timeoutMs: 5000 }), { code: 'REQUEST_FILE_BUSY' });
    assert.deepEqual(JSON.parse(readFileSync(filename, 'utf8')), {});
    assert.deepEqual(temporaryFiles(project), []);
    assert.equal(load(project.name).current.build, project.current.build);
    assert.deepEqual(load(project.name).state, {});
  });
});
