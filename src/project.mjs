import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, writeFileSync } from 'node:fs';
import { rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { bundle, controlDir, signalPath } from './bundle.mjs';
import { ReloadError } from './errors.mjs';

const home = path.resolve(process.env.EXTENSION_RELOAD_HOME || path.join(import.meta.dirname, '../projects'));
const stamp = controlDir + '/build.json';
export const aliasPattern = /^[a-z][a-z0-9_-]{0,39}$/;

function projectRoot(name) {
  if (typeof name !== 'string' || !aliasPattern.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)$/.test(name)) {
    throw new ReloadError('INVALID_NAME', '项目名须以小写字母开头，限 40 位小写字母、数字、短横线或下划线。');
  }
  return path.join(home, name);
}

function directory(folder) {
  const stat = lstatSync(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ReloadError('UNSAFE_PATH', '工作目录不允许链接。');
  return realpathSync.native(folder);
}

function readJson(filename) {
  if (!lstatSync(filename).isFile()) throw new ReloadError('UNSAFE_PATH', '需要普通配置文件。');
  return JSON.parse(readFileSync(filename, 'utf8'));
}

function replaceJson(filename, value) {
  const temp = filename + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  renameSync(temp, filename);
}

function idOf(publicKey) {
  const hex = createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

function inDirectory(parent, child) {
  const relative = path.relative(parent, child);
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function assertSource(source) {
  const actual = directory(source);
  const root = directory(home);
  if (inDirectory(root, actual) || inDirectory(actual, root)) {
    throw new ReloadError('UNSAFE_PATH', '源目录和工具的项目目录不能互相包含。');
  }
  return actual;
}

/** 返回可供本地客户端选择的项目别名。 */
export function names() {
  if (!existsSync(home)) return [];
  directory(home);
  return readdirSync(home, { withFileTypes: true })
    .filter((row) => row.isDirectory() && aliasPattern.test(row.name) &&
      existsSync(path.join(home, row.name, 'project.json'))).map((row) => row.name).sort();
}

/**
 * 只在 CLI 首次登记。公钥固定开发副本 ID，私钥不写入磁盘。
 * @param {string} name 本机项目别名。
 * @param {string} source 包含 manifest 的根目录。
 * @param {string[]} include 可选的顶层运行资源白名单。
 */
export function register(name, source, include = []) {
  const root = projectRoot(name);
  if (existsSync(root)) throw new ReloadError('ALREADY_REGISTERED', '该项目目录已经存在，请使用原别名更新。');
  if (!source || include.some((s) => !s || s.startsWith('.') || /[:/\\]/.test(s))) {
    throw new ReloadError('INVALID_SOURCE', '请指定源目录和有效的顶层文件名。');
  }
  mkdirSync(home, { recursive: true });
  const publicKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey
    .export({ type: 'spki', format: 'der' }).toString('base64');
  const project = { name, source: assertSource(path.resolve(source)), include, publicKey,
    id: idOf(publicKey), channel: 'extension_reload_' + randomUUID() };
  const next = bundle(project);
  mkdirSync(root);
  const extension = path.join(root, 'extension');
  writeSnapshot(extension, project, next, {});
  replaceJson(path.join(root, 'project.json'), project);
  return { ok: true, project: name, id: project.id, version: next.version, files: next.files.size, extension };
}

/** 读取本地登记并核对固定身份，禁止从模型参数指定资源路径。 */
export function load(name, { restorePrevious = true } = {}) {
  const root = projectRoot(name);
  if (!existsSync(root)) throw new ReloadError('NOT_REGISTERED', '未登记该项目，请先在本机使用 register。');
  directory(home);
  directory(root);
  const project = readJson(path.join(root, 'project.json'));
  if (project.name !== name || project.id !== idOf(project.publicKey) || assertSource(project.source) !== project.source) {
    throw new ReloadError('PROJECT_CHANGED', '项目登记与实际路径或标识不一致。');
  }
  const extension = path.join(root, 'extension');
  const previous = path.join(root, 'previous');
  if (!existsSync(extension) && existsSync(previous)) {
    if (!restorePrevious) {
      throw new ReloadError('COPY_RECOVERY_NEEDED', '开发副本目录缺失，上一份副本仍在。请先核对现场，状态查询不会更改目录。');
    }
    directory(previous);
    renameSync(previous, extension);
  }
  directory(extension);
  directory(path.join(extension, controlDir));
  const current = readJson(path.join(extension, stamp));
  if (current.id !== project.id) throw new ReloadError('PROJECT_CHANGED', '开发副本标识不匹配。');
  const statePath = path.join(root, 'browser.json');
  const state = existsSync(statePath) ? readJson(statePath) : {};
  return { ...project, root, extension, current, state, statePath };
}

function writeSnapshot(target, project, next, signal) {
  mkdirSync(target);
  for (const [key, bytes] of next.files) {
    const filename = path.join(target, key);
    if (!inDirectory(target, filename)) throw new ReloadError('UNSAFE_PATH', '资源名超出副本范围。');
    mkdirSync(path.dirname(filename), { recursive: true });
    writeFileSync(filename, bytes, { flag: 'wx' });
  }
  mkdirSync(path.join(target, controlDir), { recursive: true });
  replaceJson(path.join(target, stamp), { id: project.id, version: next.version, build: next.build,
    digest: next.digest, files: [...next.files.keys()] });
  replaceJson(path.join(target, signalPath), signal);
}

/** 只回收本项目上一次生成、清单完整且没有额外文件或链接的副本。 */
function retire(project, folder) {
  if (!existsSync(folder)) return;
  directory(folder);
  directory(path.join(folder, controlDir));
  const info = readJson(path.join(folder, stamp));
  const owned = new Set([...info.files, stamp, signalPath]);
  const unsafe = () => { throw new ReloadError('UNMANAGED_FILES', '旧副本内有未登记内容，请保留现场并核对。'); };
  if (info.id !== project.id || path.dirname(folder) !== project.root) unsafe();
  // Chromium 会为声明过的静态规则集写入可选索引，序号按清单顺序从 1 开始。
  const manifest = readJson(path.join(folder, 'manifest.json'));
  const rules = manifest.declarative_net_request?.rule_resources;
  const indexes = new Set(Array.isArray(rules) ? rules.map((_, index) =>
    '_metadata/generated_indexed_rulesets/_ruleset' + (index + 1)) : []);
  function inspect(prefix) {
    const entries = readdirSync(path.join(folder, prefix), { withFileTypes: true });
    if (!entries.length) unsafe();
    for (const entry of entries) {
      const key = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) inspect(key);
      else if (!entry.isFile() || (!owned.delete(key) && !indexes.has(key))) unsafe();
    }
  }
  inspect('');
  if (owned.size) unsafe();
  rmSync(folder, { recursive: true });
}

/** 在同一磁盘构造完整副本，第二次改名失败时立即恢复原目录。 */
export function publish(project, next, signal) {
  const previous = path.join(project.root, 'previous');
  const staging = path.join(project.root, 'staging');
  retire(project, previous);
  retire(project, staging);
  writeSnapshot(staging, project, next, signal);
  renameSync(project.extension, previous);
  try { renameSync(staging, project.extension); }
  catch (error) {
    renameSync(previous, project.extension);
    throw error;
  }
}

/** 原子替换浏览器正在读取的请求文件，短暂占用时只重试文件改名。 */
export async function signalBrowser(project, data) {
  directory(project.extension);
  directory(path.join(project.extension, controlDir));
  const filename = path.join(project.extension, signalPath);
  // 临时文件放在副本外。即使命令异常退出，也不会被当成副本里的未知资源。
  const temp = path.join(project.root, 'request.' + randomUUID() + '.tmp');
  const backoffMs = [20, 40, 80, 160, 320];
  await writeFile(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  try {
    for (let attempt = 0; ; attempt++) {
      try { await rename(temp, filename); return; }
      catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
        if (attempt >= backoffMs.length) {
          throw new ReloadError('REQUEST_FILE_BUSY', '浏览器请求文件暂时无法替换，当前请求未写入。请检查目录是否被占用。');
        }
        await delay(backoffMs[attempt]);
      }
    }
  } catch (error) {
    // 只清理本轮临时文件，保留原来的请求文件和真正的写入错误。
    await unlink(temp).catch(() => {});
    throw error;
  }
}

/** 保存配对和待确认标识，保留上次已核实的浏览器身份。 */
export function saveState(project, state) {
  replaceJson(project.statePath, state);
  project.state = state;
}

/**
 * 以系统本地管道串行化同一项目的更新。命令异常退出时系统释放管道。
 * @param {string} name 已登记的项目别名。
 * @param {Function} operation 持锁期间执行的操作。
 * @param {{restorePrevious?:boolean}} [loadOptions] 只读检查应关闭目录还原。
 */
export async function exclusive(name, operation, loadOptions) {
  const key = createHash('sha256').update(projectRoot(name).toLowerCase()).digest('hex').slice(0, 32);
  const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\extension_reload_' + key : '\0extension_reload_' + key;
  const mutex = createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    mutex.once('error', (err) => reject(err.code === 'EADDRINUSE'
      ? new ReloadError('BUSY', '已有同一项目的更新正在进行。') : err));
    mutex.listen(pipe, resolve);
  });
  try { return await operation(load(name, loadOptions)); }
  finally { await new Promise((resolve) => mutex.close(resolve)); }
}
