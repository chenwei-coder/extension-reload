/**
 * 此函数整体附加到开发副本的后台入口，不能引用外部模块变量。
 * 每轮只向回环端口发送身份与装载信息。回执服务只能要求本扩展重载自身。
 * @param {{build:string, signalPath:string, channel:string}} config 构建时冻结的本地标识。
 */
export function installReloadBridge(config) {
  const { chrome, crypto, fetch, setTimeout, AbortSignal } = globalThis;
  const { runtime, alarms, storage } = chrome;
  const signalUrl = runtime.getURL(config.signalPath);
  const boot = crypto.randomUUID();
  let busy = false;
  let handled = '';
  let profile;

  // 配置身份由各浏览器独立生成，同一开发目录装入不同配置时仍能区分。
  async function getProfile() {
    const saved = (await storage.local.get(config.channel))[config.channel];
    if (typeof saved === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(saved)) return saved;
    const id = crypto.randomUUID();
    await storage.local.set({ [config.channel]: id });
    return id;
  }

  async function check() {
    if (busy) return;
    busy = true;
    try {
      const response = await fetch(signalUrl + '?t=' + Date.now(), { cache: 'no-store' });
      if (!response.ok) return;
      const { nonce, port, expires } = await response.json();
      if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
          !Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + 65000 ||
          typeof nonce !== 'string' || !/^[a-f0-9]{48}$/.test(nonce) || nonce === handled) return;
      profile ??= await getProfile();
      const receipt = await fetch('http://127.0.0.1:' + port + '/receipt', {
        method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
        referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ nonce, profile, id: runtime.id, version: runtime.getManifest().version,
          build: config.build, boot }),
      });
      if (!receipt.ok) return;
      const reply = await receipt.json();
      if (reply.nonce !== nonce || Date.now() >= expires) return;
      handled = nonce;
      if (reply.action === 'reload' && reply.before === config.build) runtime.reload();
    } catch {
      // 本机命令退出或正在切换目录时可能临时不可读，下一次检查不复用旧响应。
    } finally {
      busy = false;
    }
  }

  function wake() {
    void check();
  }
  alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === config.channel) wake();
  });
  runtime.onStartup.addListener(wake);
  runtime.onInstalled.addListener(wake);
  // 空闲时由浏览器唤醒。刚装载后的连续调试只短时加快检查，不常驻定时器。
  void alarms.get(config.channel).then((alarm) => {
    if (!alarm) return alarms.create(config.channel, { periodInMinutes: 0.5 });
  });
  wake();
  for (let delay = 1000; delay <= 24000; delay += 1000) setTimeout(wake, delay);
}
