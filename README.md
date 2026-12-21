# extension_reload

用一条命令重载 Chrome 或 Edge 的本地 Manifest V3 扩展，并确认新后台已启动。工具只更新指定的开发副本，不会改动原始文件，也不会自动刷新网页。

## 快速开始

在 Windows 上安装 Node.js 22.15+，建议使用 Chrome 或 Edge 120+。在仓库根目录打开 PowerShell。**仅使用命令行时，无需安装 npm 依赖。**

1. **登记扩展。** 先用自带示例试跑。换成自己的扩展时，把 `demo` 换成项目别名，把 `./example` 换成直接包含 `manifest.json` 的目录。需要构建的项目请先构建。

   ```powershell
   node 'src/cli.mjs' 'register' 'demo' './example'
   ```

2. **首次加载。** 打开 `chrome://extensions/` 或 `edge://extensions/`，开启并保持开发者模式。点击「加载已解压的扩展程序」，选择命令返回的 `extension` 目录，示例默认为 `projects/demo/extension`。确认出现 `[DEV demo]`。

3. **重载并核对。** 保持浏览器打开，先结束扩展正在执行的任务。每次改完源码并完成构建后，只需执行下面的命令。

   ```powershell
   node 'src/cli.mjs' 'reload' 'demo'
   ```

返回 `ok: true` 和 `status: "reloaded"` 表示本次新后台已启动。`confirmed_previous` 只确认上一次更新。用 `node 'src/cli.mjs' 'list'` 查看已登记的别名。

## 目录说明

| 目录 | 用途 | 提交到 Git |
| --- | --- | --- |
| [src/](src/) | 命令行、MCP 服务和重载逻辑 | 是 |
| [example/](example/) | 可直接试跑的最小扩展，浏览器测试也会用到 | 是 |
| [test/](test/) | 单元测试和隔离浏览器测试 | 是 |
| [docs/](docs/) | 使用说明、排障步骤和测试记录 | 是 |
| `projects/` | 登记时生成，保存本机源路径、开发副本和浏览器配对状态 | 否 |
| `node_modules/` | npm 安装的依赖 | 否 |

请在原项目中修改源码。浏览器从 `projects/<别名>/extension/` 加载开发副本，重载时会替换该目录。开发副本有独立的扩展 ID 和存储，建议每个别名只用于一个浏览器配置。

## 接入 Codex（可选）

### 直接复制到 AGENTS.md

在扩展项目根目录创建 `AGENTS.md`，复制[模板全文](AGENTS.md)进去。已有同名文件时，追加到末尾即可。打开新的 Codex 会话，输入「接入并更新当前扩展，核对浏览器加载的版本」。能运行本机命令的客户端可直接使用 CLI。

### 使用 MCP

在工具目录执行一次。服务启动时会向客户端列出本机登记的别名，建议使用不含个人信息的名称。

```powershell
npm.cmd ci --ignore-scripts
codex mcp add 'extension_reload' -- (Get-Command 'node').Source (Resolve-Path -LiteralPath 'src/mcp.mjs').Path
codex mcp get 'extension_reload'
```

接入后，调用 `extension_reload` 时只需传入 `{ "project": "demo" }`。首次登记和加载步骤与上面相同。

## 刷新一次后仍然是旧代码怎么办

- 后台已更新但页面没变时，先保存输入，再刷新受影响的网页或重新打开扩展弹窗。
- 改了代码但 `sourceSha256` 没变时，核对构建输出和登记路径，确认改动已写入目标目录。
- 返回 `UNCONFIRMED` 时，先检查扩展管理页中的加载错误，修复后用同一别名核对原更新，避免循环重试。

[完整用法与错误码](docs/usage.md) · [测试与审查记录](docs/verification.md) · [稳定性测试](docs/stability.md)

## 许可证

Copyright (c) 2026, chenwei-coder

本项目采用 [BSD-2-Clause](LICENSE)。**分发原版或修改版时，必须保留含 GitHub 用户名 `chenwei-coder` 的版权声明、许可条件和免责声明。** 分发源码时保留在源码中，分发二进制文件时在随附文档或其他材料中一并提供。
