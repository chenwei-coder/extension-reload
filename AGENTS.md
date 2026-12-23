## 用 extension_reload 更新本地浏览器扩展

用户要求接入、重载或修改后调试 Chrome / Edge 扩展时，按以下流程处理指定的 Manifest V3 开发副本。纯文档改动无需重载。

1. 按当前插件的构建说明找到直接包含 manifest.json 的可加载目录。需要构建时先执行项目已有的构建命令，构建失败就停止。多个目标无法区分时再询问用户。
2. 已明确登记别名且 MCP 可用时，直接按第 4 步更新。否则在用户指定位置、项目旁、桌面或下载目录找 extension_reload、extension-reload 或 extension-reload-main，核对 package.json 的 name 为 extension_reload。用 Node.js 22.15+ 运行 src/cli.mjs，无需安装 npm 依赖。下方的路径和别名由你替换成实际值，不让用户代填。
3. 执行 node 'CLI绝对路径' 'list'。从工具的 projects 目录或 EXTENSION_RELOAD_HOME 指定目录核对各别名下 project.json 的 source，复用与插件输出目录匹配的别名。首次接入时取一个以小写字母开头的简短英文别名，避免重名，执行 node 'CLI绝对路径' 'register' '别名' '输出目录绝对路径'。给出返回的 extension 完整路径和 ID，请用户在目标浏览器扩展管理页开启开发者模式，加载该已解压目录一次。装载后继续。
4. 确认目标插件可中断后，调用 MCP 工具 extension_reload，唯一参数 project 填实际别名。MCP 不可用时执行 node 'CLI绝对路径' 'reload' '别名'。同一请求只用一个入口。无法在本机执行时说明未执行。
5. 只有 ok 为 true、status 为 reloaded，且项目、扩展 ID 和运行版本符合预期，才报告本次后台已更新，附版本和 build。升级验收以浏览器实际运行版本从旧版变为目标新版为准。同版本重载、confirmed_previous 和网页刷新均不计作升级。confirmed_previous 只确认上次更新，若有新改动再发起一次更新。BUSY 等待原命令。UNCONFIRMED 先核对原更新，禁止循环重发或换入口重试。其他错误报告原因和下一步。
6. 界面仍旧时核对构建目录和 sourceSha256。后台未确认时，检查加载错误，对照 ID 在扩展管理页重新加载目标开发副本，再核对原更新。仅重新启用可能仍保留旧版本。网页刷新只辅助验证内容脚本，先保存输入，按需刷新受影响的网页或重开弹窗。不要操作无关页面或扩展。只验证了后台时明确说明网页尚未验证。
