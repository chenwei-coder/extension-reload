# 扩展升级稳定性测试

**以浏览器实际运行的扩展版本为准，页面刷新只辅助验证内容脚本。** 测试对象是由 `extension_reload` 更新的独立 MV3 扩展。

## 验收标准

1. 每轮修改两个样例的 `manifest.json`，各自将版本号末段加一，同时更新后台代码。通过同一个 MCP 客户端并发调用 `extension_reload`。
2. 每个扩展独立核对 ID、目标版本和新构建。源清单、开发副本清单、`reloaded` 回执、后台 `chrome.runtime.getManifest().version` 必须一致。检查按钮标题、配对身份、已确认的 `build`，且没有待确认记录。
3. 每个扩展至少连续通过 20 次升版。任一步失败即中止。同版本重载、`confirmed_previous`、空闲恢复和网页刷新都不计入连续升版。
4. 每轮另查普通后台样例的内容脚本。已打开的本地网页应保留上轮版本，实际刷新后应读到本轮版本。

## 实测结果

2026-12-23，Windows 11、Node.js 26.13.0、Playwright Core 1.66.1。两款浏览器各用独立配置和临时项目，均使用 Codex 已登记的 stdio 启动命令。

| 浏览器 | 普通后台 `1.0.2 → 1.0.22` | 模块后台 `2.0.0 → 2.0.20` | 辅助网页刷新 | 单次中位数 | P95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chrome 159.0.8154.108 | 20/20 | 20/20 | 20/20 | 1322.5 ms | 4667 ms |
| Edge 159.0.4402.72 | 20/20 | 20/20 | 20/20 | 1138.5 ms | 3711 ms |

合计 **80/80 次升版**，辅助网页刷新 **40/40 次**。每个浏览器的耗时按并发阶段 40 次调用分别统计，从发起调用到读回后台版本和标题，未计网页刷新。

## 附加场景

- **首次重载未生效。** 测试主动让样例忽略一次自重载。再次核对没有重发指令。两款浏览器停用再启用后，标题已更新，磁盘为 `1.0.2`，运行版本仍为 `1.0.1`。工具返回 `UNCONFIRMED` 并保留待确认构建。测试单独触发一次 `chrome.runtime.reload()` 后运行版本变为 `1.0.2`，MCP 返回相同构建的 `confirmed_previous`。
- **同版本重载。** 只改内容脚本，连续重载两次，源码摘要相同、构建标识不同。原网页保留 `before`，刷新后变为 `after`。
- **停用与重启。** 停用样例后返回 `OFFLINE`，原状态不变。重新启用后 CLI 更新成功。另在 Chrome 复用原测试配置重启，无需重新安装。
- **空闲恢复。** 两款浏览器静置 36 秒后均从 `1.0.22` 升到 `1.0.23`。Chrome 用时 22.549 秒，Edge 用时 21.448 秒。未断言空闲期间后台一定退出。

## 复现

在仓库目录安装依赖后执行。未登记 Codex 服务时可省略 `--codex`。省略 `--stability` 仅做快速检查。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd test
$env:EXTENSION_RELOAD_BROWSER = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
node 'test/browser.mjs' '--codex' '--restart' '--stability' '--idle'
$env:EXTENSION_RELOAD_BROWSER = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
node 'test/browser.mjs' '--codex' '--stability' '--idle'
```

脚本只在隔离配置中装载样例、切换开关和刷新本地网页。日常工具不会自动执行这些操作。另见[测试与审查记录](verification.md)。
