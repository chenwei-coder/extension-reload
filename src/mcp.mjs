import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { aliasPattern, names } from './project.mjs';
import { reload } from './reload.mjs';
import { failure } from './errors.mjs';

const server = new McpServer({ name: 'extension_reload', version: '1.0.0' });
const registered = names().join(', ') || '请先用本机 register 登记项目';
server.registerTool('extension_reload', {
  title: '更新本机开发扩展',
  description: '仅按用户指定的项目别名更新本机 MV3 开发副本。启动时的项目有 ' + registered +
    '。返回 confirmed_previous 仅表示上次更新已核实。请勿自动重试结果未知的调用。',
  inputSchema: z.strictObject({ project: z.string().regex(aliasPattern).describe('本机登记的项目别名') }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
}, async ({ project }, { signal }) => {
  const result = await reload(project, { signal }).catch(failure);
  return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !result.ok };
});
await server.connect(new StdioServerTransport());
