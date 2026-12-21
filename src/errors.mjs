/** 只向命令行及 MCP 返回可公开的故障原因，不转发源文件或请求正文。 */
export class ReloadError extends Error {
  /**
   * @param {string} code 稳定错误码。
   * @param {string} message 可操作的原因。
   */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * 将系统异常限制在已知的文件和端口故障范围内。
 * @param {unknown} error 捕获到的异常。
 * @returns {{ok:false,code:string,message:string}}
 */
export function failure(error) {
  if (error instanceof ReloadError) return { ok: false, code: error.code, message: error.message };
  const code = ['EACCES', 'ENOSPC', 'ENOENT', 'EPERM', 'EBUSY', 'EEXIST'].includes(error?.code)
    ? error.code : 'LOCAL_ERROR';
  return { ok: false, code, message: '本机文件或端口操作失败，请检查目录、占用和可用空间。' };
}
