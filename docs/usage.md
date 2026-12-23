# 使用说明与排障

[返回快速开始](../README.md#快速开始)

## 登记自己的扩展

在工具根目录运行以下命令。将 `notes` 换成项目别名，将示例路径换成已构建的扩展目录。在其他目录执行时，请使用 `src/cli.mjs` 的绝对路径。

```powershell
node 'src/cli.mjs' 'register' 'notes' 'D:/projects/notes/dist'
```

在浏览器中首次加载返回的 `extension` 目录，并保持开发者模式开启。之后在原项目重新构建，确认后台任务可以中断，再执行重载。

```powershell
node 'src/cli.mjs' 'reload' 'notes'
```

- 同一工具可管理多个项目，每个项目单独登记。首次更新会绑定最先响应的浏览器配置。在另一套配置调试时，请用另一个别名登记。
- 开发副本有独立扩展 ID 和存储。依赖原 ID 的 OAuth、外部消息或登录可能需要调整。避免原版和开发副本同时注入同一页面。
- 只登记可信的扩展。重载可能关闭弹窗并中断后台任务。工具不操作页面、登录、发布或商店更新。日常重载无需远程调试端口或常驻网页。

## 文件范围

别名长度为 1 至 40 个字符，以小写字母开头，只包含小写英文字母、数字、短横线或下划线。默认忽略点开头的文件和目录、依赖、部分测试与文档目录、常见密钥和归档文件。按需在登记命令末尾追加顶层文件名或目录名作为包含清单，例如 `'worker.js' 'assets' 'popup'`。`manifest.json` 始终读取。工具拒绝符号链接、超过 96 MiB 或 6000 个文件的输入。保持输出目录内只有扩展运行资源。不要在 `projects` 内编辑文件或把开发副本作为交付包。

## 配置 MCP

[用户级配置与调用参数](../README.md#使用-mcp)。移动工具目录后需更新启动路径。移除服务可执行 `codex mcp remove 'extension_reload'` 或 `claude mcp remove --scope 'user' 'extension_reload'`。

## 如何判断更新结果

**升级验收先核对运行版本。** 记录当前版本，修改目标扩展的 `manifest.json` 并构建。重载后，核对 `id` 和 `version` 是否对应目标扩展及新版。自动化测试另从目标后台读取 `chrome.runtime.getManifest().version`。日常同版本重载可核对 `build` 和源码摘要，网页刷新仅辅助验证内容脚本。

| 结果 | 含义与下一步 |
| --- | --- |
| `reloaded` | 新后台已经按本次构建标识回执。`version` 是运行版本，`build` 每次变化，`sourceSha256` 对应命令开始时的源文件快照。 |
| `confirmed_previous` | 这次仅确认上次结果。若之后又改了文件，再明确发起新的更新。 |
| `NOT_REGISTERED` / `INVALID_NAME` | 核对本机别名和登记目录。 |
| `BUSY` | 同一项目正在处理更新，等待原命令结束。 |
| `INVALID_SOURCE` | 检查清单、后台路径、语法和构建输出。 |
| `OFFLINE` / `WRONG_PROFILE` | 打开正确的浏览器配置，核对已加载的开发目录和开发者模式，检查本机回环权限、扩展 CSP 和后台错误。 |
| `REQUEST_FILE_BUSY` | Windows 持续占用请求文件，本轮请求未写入。检查开发目录的文件占用后再操作。短暂占用时工具只重试文件替换。 |
| `STALE_BROWSER` | 运行副本与磁盘不一致，核对扩展 ID 后在管理页重新加载相应副本。 |
| `UNCONFIRMED` | 上次切换后还没有可靠的启动回执。检查扩展管理页中的错误，修复后核对原更新，不要循环重试。 |
| `UNMANAGED_FILES` | 旧副本中有清单以外的内容。先核对来源，保留需要的文件。 |

CLI 输出单个 JSON，成功退出码为 0，失败为 1。MCP 失败返回 `isError`。默认等待上限为 48 秒，浏览器休眠、限流或系统挂起可能导致超时。回执只说明加载到了带新标识的后台入口。内容脚本、业务逻辑和异步初始化要分别验证。

## 只读核对当前状态

在工具目录运行下面的命令，将 `notes` 换成要检查的别名。

```powershell
node 'src/cli.mjs' 'status' 'notes'
```

输出包含登记的 `sourcePath`、浏览器应加载的 `extension` 路径和扩展 `id`。`source` 是按重载规则读取的源目录，`copy` 是生成开发副本时保存的版本和摘要。`sourceChanged: true` 表示两个摘要不同，即使版本号相同。源文件校验失败时，`source` 带错误码，`sourceChanged` 为 `null`。

| `recordedBrowserState` | 保存的后台回执 |
| --- | --- |
| `unrecorded` | 当前项目没有已保存的确认或待确认记录。核对目标浏览器是否加载了返回的目录和 ID。 |
| `pending` | 当前磁盘副本已有一次待确认的更新。按 `UNCONFIRMED` 排查。 |
| `confirmed` | 当前磁盘构建曾收到新后台的启动回执。旧网页上的内容脚本仍须单独检查。 |
| `mismatch` | 磁盘构建标识与记录不一致。保留现场并核对登记目录。 |

状态查询不发出重载请求，也不检查浏览器此刻是否在线。如果同一项目正在更新，会返回 `BUSY`。如果开发副本目录缺失且上一份副本仍在，会返回 `COPY_RECOVERY_NEEDED` 并保留原目录状态。

## 刷新一次后仍然是旧代码怎么办

1. **对照构建目录。** 用 `status` 检查源路径、开发副本、扩展 ID 和版本。改过代码但 `sourceSha256` 未变化时，核对构建输出和包含清单。
2. **后台未确认。** 收到 `UNCONFIRMED` 时，先在 `chrome://extensions/` 或 `edge://extensions/` 检查加载错误。确认可以中断任务后，按 ID 找到目标开发副本，点击「重新加载」，再用原别名核对。仅停用再启用可能出现标题已变、运行版本仍旧的情况。
3. **核对恢复结果。** `confirmed_previous` 只核实上次构建。等待期间若有新改动，再构建并发起新更新。仍有错误时检查后台导入、权限和配置，避免循环重发。
4. **后台已确认。** 原网页可能仍运行旧内容脚本。保存输入后刷新受影响的网页，或重新打开扩展弹窗。工具不会自动操作网页或开关。

实测情况见[扩展升级稳定性测试](stability.md)。

## 技术栈与实现

使用 Node.js ESM、内置文件系统、HTTP、命名管道和 SHA-256。MCP 采用官方 `@modelcontextprotocol/sdk`、stdio 和 Zod。浏览器端使用 Manifest V3、`chrome.alarms`、`chrome.storage.local` 与 `chrome.runtime.reload()`。`node:test` 和 Playwright Core 只用于测试。精确依赖版本由 `package-lock.json` 固定。

1. `src/project.mjs` 管理本机登记、独立的开发 ID、目录切换和同项目互斥。`EXTENSION_RELOAD_HOME` 可覆盖默认的 `projects` 根目录。CLI 与 MCP 应共用一个根目录。测试另设临时目录。
2. `src/bundle.mjs` 为开发副本保留原后台路径和模块类型，无后台时生成独立入口。副本使用独立公钥，移除商店更新地址，并增加 `storage`、`alarms` 和 `http://127.0.0.1/*`。开发代码只随副本存在。请保留这些权限并检查原扩展是否限制本地连接或清空自身存储。
3. `src/bridge.mjs` 在启动后短时检查本地请求文件，空闲时由浏览器约每 30 秒唤醒。只有发现未过期的请求才向本机发送回执。`src/receipts.mjs` 在单次命令期间只监听 `127.0.0.1` 随机端口，核对扩展来源、项目 ID 和一次性随机值。信任本机用户、已登记的扩展代码与工作目录，项目间不共享浏览器配置身份。
4. `src/reload.mjs` 收到正确旧后台的响应后才切换目录，保留上一份副本。后台自行重载，随后核对新实例、构建标识、版本和配置。未确认时只核实上一次结果。`src/cli.mjs` 与 `src/mcp.mjs` 共用这条调用链。

验证记录及复现命令见 [测试与审查记录](verification.md)。
