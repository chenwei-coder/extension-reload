import { randomUUID, createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Script } from 'node:vm';
import { spawnSync } from 'node:child_process';
import { installReloadBridge } from './bridge.mjs';
import { ReloadError } from './errors.mjs';

export const controlDir = 'extension_reload_local';
export const signalPath = controlDir + '/request.json';
const skipped = new Set(['node_modules', '_metadata', 'coverage', 'test', 'tests', 'docs',
  'scratch', 'artifacts', 'reports', 'tools', 'package.json', 'package-lock.json', 'pnpm-lock.yaml',
  'yarn.lock', 'agents.md', 'readme.md']);
const blocked = /(?:^\.|\.(?:pem|key|pfx|p12|crx|zip|log|map|sql|sqlite|bak)$)/i;
const maxBytes = 96 * 1024 * 1024;

function invalid(message) {
  throw new ReloadError('INVALID_SOURCE', message);
}

export function validVersion(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(value) &&
    value.split('.').every((part) => Number(part) <= 65535) && /[1-9]/.test(value);
}

/** 只读一次输入，以同一份字节计算摘要并生成副本。 */
function snapshot(source, include) {
  const files = new Map();
  let total = 0;
  function visit(relative, depth) {
    if (depth > 32) invalid('目录层级过深，请指定已构建的扩展目录。');
    const folder = path.join(source, relative);
    for (const name of readdirSync(folder).sort()) {
      const lower = name.toLowerCase();
      if (!relative && lower === controlDir) invalid('扩展目录与开发控制目录重名，不能嵌套接入。');
      if (!relative && include.length && name !== 'manifest.json' && !include.includes(name)) continue;
      if (blocked.test(name) || lower === 'node_modules' || lower === '_metadata' ||
          (!relative && !include.length && skipped.has(lower))) continue;
      const key = relative ? relative + '/' + name : name;
      const file = path.join(source, key);
      const stat = lstatSync(file);
      if (stat.isSymbolicLink()) invalid('扩展包含链接，请使用普通文件组成的构建输出。');
      if (stat.isDirectory()) {
        visit(key, depth + 1);
      } else if (stat.isFile()) {
        if ((total += stat.size) > maxBytes || files.size >= 6000) invalid('扩展超过 96 MiB 或 6000 个文件。');
        files.set(key, readFileSync(file));
      } else invalid('扩展包含非常规文件。');
    }
  }
  visit('', 0);
  const present = new Set([...files.keys()].map((key) => key.split('/')[0]));
  if (include.some((name) => !present.has(name))) invalid('包含清单中有缺失、受限或空的项目。');
  return files;
}

function checkSyntax(code, module) {
  if (module) {
    const result = spawnSync(process.execPath, ['--check', '--input-type=module'], {
      input: code, windowsHide: true, timeout: 5000, stdio: ['pipe', 'ignore', 'ignore'],
    });
    if (result.status !== 0) invalid('模块后台入口未通过语法检查。');
  } else {
    try { new Script(code); } catch { invalid('后台入口未通过语法检查，请核对实际构建产物。'); }
  }
}

/**
 * 生成独立 MV3 开发副本。保留原后台入口路径及模块模式，避免破坏相对导入。
 * @param {{source:string, name:string, include:string[], channel:string, publicKey:string}} project 本机项目登记。
 * @returns {{files:Map<string,Buffer>, build:string, digest:string, version:string}}
 */
export function bundle(project) {
  const files = snapshot(project.source, project.include);
  let manifest;
  try { manifest = JSON.parse(files.get('manifest.json').toString('utf8').replace(/^\uFEFF/, '')); }
  catch { invalid('请选择包含有效 manifest.json 的扩展目录。'); }
  if (manifest?.manifest_version !== 3 || typeof manifest.name !== 'string' || !manifest.name.trim() ||
      !validVersion(manifest.version)) invalid('只支持名称和版本号有效的 Manifest V3 扩展。');
  const hash = createHash('sha256');
  for (const [file, bytes] of files) hash.update(JSON.stringify([file, bytes.length])).update(bytes);
  const digest = hash.digest('hex');
  const build = randomUUID();
  if (manifest.background == null) manifest.background = { service_worker: controlDir + '/worker.js' };
  else if (!files.has(manifest.background.service_worker)) invalid('找不到 manifest 中的后台入口。');
  const entry = manifest.background.service_worker;
  const worker = files.get(entry)?.toString('utf8') ?? '';
  const config = JSON.stringify({ build, signalPath, channel: project.channel });
  const code = worker + '\n;(' + installReloadBridge.toString() + ')(' + config + ');\n';
  checkSyntax(code, manifest.background.type === 'module');
  files.set(entry, Buffer.from(code));
  // 每次登记只保留开发副本的公开标识，隔离正式扩展和其他项目。
  manifest.key = project.publicKey;
  delete manifest.update_url;
  manifest.name = '[DEV ' + project.name + '] ' + manifest.name;
  for (const key of ['permissions', 'host_permissions']) {
    if (manifest[key] != null && !Array.isArray(manifest[key])) invalid('扩展权限列表格式有误。');
  }
  manifest.permissions = [...new Set([...(manifest.permissions ?? []), 'alarms', 'storage'])];
  manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), 'http://127.0.0.1/*'])];
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  return { files, build, digest, version: manifest.version };
}
