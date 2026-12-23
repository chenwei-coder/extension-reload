import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { aliasPattern } from './project.mjs';
import { reload } from './reload.mjs';
import { status } from './status.mjs';
import { failure } from './errors.mjs';

const server = new McpServer({ name: 'extension_reload', version: '1.0.0' });
// 工具说明会被客户端缓存。只在实际调用时解析别名，避免公开本机登记列表。
const inputSchema = z.strictObject({ project: z.string().regex(aliasPattern).describe('本机登记的项目别名') });
server.registerTool('extension_reload', {
  title: '更新本机开发扩展',
  description: '按指定别名重载本机 MV3 开发副本。升级时核对返回的扩展 ID 和运行版本。' +
    'confirmed_previous 只确认上次更新。请勿自动重试结果未知的调用。',
  inputSchema,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
}, async ({ project }, { signal }) => {
  const result = await reload(project, { signal }).catch(failure);
  return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !result.ok };
});
server.registerTool('extension_reload_status', {
  title: '只读检查本机开发扩展',
  description: '只读取用户指定的本机登记项目，比较源目录和开发副本，并报告最近保存的浏览器启动回执。不会重载扩展或检查浏览器在线状态。',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ project }) => {
  const result = await status(project).catch(failure);
  return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !result.ok };
});
await server.connect(new StdioServerTransport());
