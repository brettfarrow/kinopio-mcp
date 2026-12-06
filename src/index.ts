#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { loadConfigEnv, readConfig } from './config.js';
import { KinopioClient } from './client.js';
import { createServer } from './server.js';

try {
  loadConfigEnv();
  const { apiKey } = readConfig();
  const api = new KinopioClient(apiKey);
  const handle = serveStdio(() => createServer(api), {
    onerror: () => console.error('Kinopio MCP transport error.'),
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => { void handle.close().finally(() => process.exit(0)); });
  }
} catch {
  console.error('Unable to start Kinopio MCP. Check that .env is readable and KINOPIO_API_KEY is set to a Kinopio app API key with edit scope (or delete scope for card deletion).');
  process.exitCode = 1;
}
