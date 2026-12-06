import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';

export function loadConfigEnv() {
  // Resolve relative to the installation, since MCP clients choose their own cwd.
  const path = fileURLToPath(new URL('../.env', import.meta.url));
  try {
    loadEnvFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const apiKey = env.KINOPIO_API_KEY?.trim();
  if (!apiKey || /[\r\n]/.test(apiKey)) {
    throw new Error('Set KINOPIO_API_KEY to a Kinopio app API key with edit scope (or delete scope for card deletion).');
  }
  return { apiKey };
}
