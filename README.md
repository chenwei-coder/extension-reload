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

**升级验收以浏览器实际运行的扩展版本为准。** 修改目标扩展的 `manifest.json` 并构建后，核对返回的 `id` 和 `version`。日常调试可同版本重载。刷新网页只辅助验证内容脚本，详见[连续升版测试](docs/stability.md)。

请在原项目中修改源码。`projects/<别名>/extension/` 是可替换的开发副本，有独立的 ID 和存储。建议每个浏览器配置使用不同别名。`projects/` 和 `node_modules/` 不提交到 Git。

## 使用 MCP

`extension_reload` 通过标准 stdio 在本机运行。Codex 和 Claude Code 均可按当前 Windows 用户全局配置，跨项目使用。

| 工具 | 用途 |
| --- | --- |
| `extension_reload` | 重载指定开发副本，返回运行版本和构建标识 |
| `extension_reload_status` | 只读比较源码与开发副本，查看上次后台回执 |

两个工具都只接受已登记的别名，例如 `{ "project": "demo" }`。工具说明不列出本机项目。

在仓库目录执行一次依赖安装，再为需要的客户端添加服务。已配置的客户端可直接执行对应的 `get` 命令核对。

```powershell
npm.cmd ci --ignore-scripts
$node = (Get-Command 'node').Source
$server = (Resolve-Path -LiteralPath 'src/mcp.mjs').Path

codex mcp add 'extension_reload' -- $node $server
codex mcp get 'extension_reload'

claude mcp add --scope 'user' 'extension_reload' -- $node $server
claude mcp get 'extension_reload'
```

配置后重启客户端会话。其他 stdio 客户端可使用相同的 Node.js 和服务入口绝对路径。需要自动接入流程时，把 [AGENTS.md 模板](AGENTS.md) 追加到扩展项目的 `AGENTS.md`。

## 刷新一次后仍然是旧代码怎么办

- 在工具目录运行 `node 'src/cli.mjs' 'status' 'demo'`，对比登记的源目录和磁盘上的开发副本，查看有没有后台确认记录。这一步不会重载浏览器。
- 后台已更新但页面没变时，先保存输入，再刷新受影响的网页或重新打开扩展弹窗。
- 改了代码但 `sourceSha256` 没变时，核对构建输出和登记路径，确认改动已写入目标目录。
- 返回 `UNCONFIRMED` 时，先检查扩展管理页中的加载错误，修复后用同一别名核对原更新，避免循环重试。

[完整用法与错误码](docs/usage.md) · [测试与审查记录](docs/verification.md) · [稳定性测试](docs/stability.md)

## 许可证

Copyright (c) 2026, chenwei-coder

本项目采用 [BSD-2-Clause](LICENSE)。**分发原版或修改版时，必须保留含 GitHub 用户名 `chenwei-coder` 的版权声明、许可条件和免责声明。** 分发源码时保留在源码中，分发二进制文件时在随附文档或其他材料中一并提供。
