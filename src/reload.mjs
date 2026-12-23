import { bundle, validVersion } from './bundle.mjs';
import { exclusive, publish, saveState, signalBrowser } from './project.mjs';
import { openReceipts } from './receipts.mjs';
import { ReloadError } from './errors.mjs';

/**
 * 依次核对当前后台和新后台。已发出但未确认时，下一次调用只核对上次结果。
 * @param {string} name 已登记的本地别名。
 * @param {{timeoutMs?:number,signal?:AbortSignal}} options 命令有效期及客户端取消信号。
 */
export async function reload(name, { timeoutMs = 48000, signal } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) {
    throw new ReloadError('TIMEOUT_RANGE', '超时须在 100 至 60000 毫秒之间。');
  }
  return exclusive(name, async (project) => {
    const started = Date.now();
    const recovering = Boolean(project.state.pending);
    const next = recovering ? null : bundle(project);
    const { promise, resolve, reject } = Promise.withResolvers();
    let done = false;
    let otherProfile = false;
    let mismatchedVersion;
    function stop(error) {
      if (done) return;
      done = true;
      reject(error);
    }
    function unavailable() {
      if (project.state.pending) {
        if (mismatchedVersion) {
          return new ReloadError('UNCONFIRMED', '新后台报告的运行版本为 ' + mismatchedVersion +
            '，目标版本为 ' + project.state.pending.version + '。请在扩展管理页重新加载该开发副本，再核对原更新。');
        }
        return new ReloadError('UNCONFIRMED', '上次更新尚未核实，请检查扩展管理页的加载错误或手动重载该开发副本，再执行同一命令核对。');
      }
      if (otherProfile) return new ReloadError('WRONG_PROFILE', '仅收到其他浏览器配置的回执，请打开已配对的浏览器。');
      return new ReloadError('OFFLINE', '未收到 [DEV ' + name + ']（扩展 ID ' + project.id +
        '）的响应。请在扩展管理页核对 ID，并确认已启用登记的开发副本目录。');
    }
    function receive(report, request) {
      if (done) return;
      const { profile, pending } = project.state;
      if (profile && profile !== report.profile) {
        otherProfile = true;
        return;
      }
      try {
        if (pending) {
          if (report.build !== pending.build || report.boot === pending.boot) return 'wait';
          // 重新启用扩展时可能运行新脚本却仍使用旧清单。继续等待匹配的版本，超时后报告差异。
          if (report.version !== pending.version) {
            if (validVersion(report.version)) mismatchedVersion = report.version;
            return 'wait';
          }
          saveState(project, { profile, confirmed: report.build });
          done = true;
          resolve({ ok: true, status: recovering ? 'confirmed_previous' : 'reloaded', project: name,
            id: project.id, version: report.version, build: report.build, sourceSha256: pending.digest,
            durationMs: Date.now() - started });
          return 'confirmed';
        }
        if (report.build !== project.current.build || report.version !== project.current.version) {
          stop(new ReloadError('STALE_BROWSER', '浏览器中的副本与本机登记不一致，请从扩展管理页重新加载登记目录。'));
          return;
        }
        if (request.expires - Date.now() < 80) return;
        publish(project, next, request);
        saveState(project, { profile: report.profile, pending: { build: next.build,
          digest: next.digest, version: next.version, boot: report.boot } });
        return 'reload';
      } catch (error) { stop(error); }
    }
    const endpoint = await openReceipts(project.id, timeoutMs, receive);
    const timer = setTimeout(() => stop(unavailable()), timeoutMs);
    const cancel = () => stop(project.state.pending ? unavailable() : new ReloadError('CANCELLED', '已取消本次等待。'));
    let writing;
    try {
      if (signal?.aborted) cancel();
      else {
        signal?.addEventListener('abort', cancel, { once: true });
        writing = signalBrowser(project, endpoint.signal).then(() => true, (error) => {
          stop(error);
          return false;
        });
      }
      return await promise;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      try {
        // 先等写入结束，取消时清空操作也不会和初次写入交错。
        if (await writing) {
          try { await signalBrowser(project, {}); }
          catch { /* 端口关闭后旧信号失效，清空失败不改变已知更新结果。 */ }
        }
      } finally { await endpoint.close(); }
    }
  });
}
