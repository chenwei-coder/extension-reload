import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { ReloadError } from './errors.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

/**
 * 创建一次命令专用的 IPv4 回环端口，只接收指定扩展的短回执。
 * @param {string} id 登记时确定的扩展 ID。
 * @param {number} timeoutMs 本轮最长有效毫秒数。
 * @param {Function} receive 同步核验身份并决定本次响应。
 * @returns {Promise<{signal:object, close:Function}>}
 */
export async function openReceipts(id, timeoutMs, receive) {
  const signal = { nonce: randomBytes(24).toString('hex'), port: 0, expires: Date.now() + timeoutMs };
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 4000, headersTimeout: 3000 }, (req, res) => {
    res.setHeader('Connection', 'close');
    res.setHeader('Cache-Control', 'no-store');
    function reject() { res.writeHead(403).end(); }
    const { headers } = req;
    if (req.method !== 'POST' || req.url !== '/receipt' || headers.host !== '127.0.0.1:' + signal.port ||
        headers.origin !== 'chrome-extension://' + id || headers['content-type'] !== 'text/plain' ||
        !/^[1-9]\d{0,3}$/.test(headers['content-length']) || Number(headers['content-length']) > 1024) {
      reject();
      return;
    }
    let raw = '';
    req.setEncoding('utf8');
    req.on('error', () => res.destroy());
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let report;
      try { report = JSON.parse(raw); } catch { return reject(); }
      if (report?.nonce !== signal.nonce || report.id !== id || Date.now() >= signal.expires ||
          ![report.build, report.boot, report.profile].every((s) => typeof s === 'string' && uuid.test(s)) ||
          typeof report.version !== 'string' || report.version.length > 32) return reject();
      const action = receive(report, signal);
      if (!action) return reject();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ nonce: signal.nonce, action, before: report.build }));
    });
  });
  server.maxConnections = 8;
  server.setTimeout(5000, (socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once('error', () => reject(new ReloadError('LISTEN_FAILED', '无法启动本机回执端口。')));
    server.listen(0, '127.0.0.1', resolve);
  });
  signal.port = server.address().port;
  return { signal, close: async () => {
    const stop = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await stop;
  } };
}
