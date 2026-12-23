import { names, register } from './project.mjs';
import { reload } from './reload.mjs';
import { ReloadError, failure } from './errors.mjs';
import { status } from './status.mjs';

const usage = 'node src/cli.mjs register <别名> <目录> [顶层文件或目录...] | reload <别名> | status <别名> | list';

/** 只允许在本机终端登记项目。标准输出始终只有一个 JSON 对象。 */
async function main([action, name, source, ...include]) {
  if (action === 'register' && name && source) return register(name, source, include);
  if (action === 'list' && !name) return { ok: true, projects: names() };
  if (action === 'status' && name && !source) return status(name);
  if (action === 'reload' && name && !source) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    try { return await reload(name, { signal: controller.signal }); }
    finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
  }
  if (action === '--help' || !action) return { ok: true, usage };
  throw new ReloadError('USAGE', usage);
}

const result = await main(process.argv.slice(2)).catch(failure);
console.log(JSON.stringify(result));
if (!result.ok) process.exitCode = 1;
