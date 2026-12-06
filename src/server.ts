import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { ApiError, KinopioClient } from './client.js';
import { createTools } from './tools.js';

// package.json sits one level above both src/ and dist/.
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

export function createServer(api: KinopioClient) {
  const server = new McpServer({ name: 'kinopio-mcp', version });
  for (const tool of createTools(api)) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: tool.schema,
      annotations: {
        readOnlyHint: tool.readOnly,
        destructiveHint: !tool.readOnly && (tool.name.startsWith('update_') || tool.name.startsWith('delete_')),
        idempotentHint: tool.readOnly || tool.name.startsWith('update_') || tool.name.startsWith('delete_'),
        openWorldHint: true,
      },
    }, async input => {
      try {
        // Parse again here to keep strict validation independent of SDK behavior.
        const parsed = tool.schema.safeParse(input);
        if (!parsed.success) throw new ApiError('Invalid tool arguments. Check the tool schema.');
        const data = await tool.run(parsed.data);
        const structuredContent = { result: data };
        return { structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: error instanceof ApiError ? error.message : 'Unable to complete the Kinopio operation.' }],
        };
      }
    });
  }
  return server;
}
