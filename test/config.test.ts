import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

function runConfig(file: string | undefined, inherited?: string, invalidFile = false) {
  const root = mkdtempSync(join(tmpdir(), 'kinopio-config-'));
  try {
    mkdirSync(join(root, 'dist'));
    mkdirSync(join(root, 'unrelated'));
    copyFileSync(resolve('dist/config.js'), join(root, 'dist/config.mjs'));
    if (file !== undefined) writeFileSync(join(root, '.env'), file);
    if (invalidFile) mkdirSync(join(root, '.env'));
    writeFileSync(join(root, 'unrelated/.env'), 'KINOPIO_API_KEY=wrong-directory-key');
    const env = { ...process.env };
    delete env.KINOPIO_API_KEY;
    if (inherited !== undefined) env.KINOPIO_API_KEY = inherited;
    return spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { loadConfigEnv, readConfig } from ${JSON.stringify(pathToFileURL(join(root, 'dist/config.mjs')).href)};
      loadConfigEnv();
      console.log(JSON.stringify(readConfig()));
    `], { cwd: join(root, 'unrelated'), env, encoding: 'utf8', timeout: 5000 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('loads installation .env with dotenv syntax regardless of working directory', () => {
  const result = runConfig('# App key\nKINOPIO_API_KEY="file-key"\n');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '{"apiKey":"file-key"}\n');
  assert.equal(result.stderr, '');
});

test('existing environment overrides .env, including an explicitly empty value', () => {
  const result = runConfig('KINOPIO_API_KEY=file-key', 'environment-key');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '{"apiKey":"environment-key"}\n');
  assert.equal(runConfig('KINOPIO_API_KEY=file-key', '').status, 1);
});

test('missing .env permits environment-only configuration but still requires a key', () => {
  assert.equal(runConfig(undefined, 'environment-key').status, 0);
  const missing = runConfig(undefined);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /KINOPIO_API_KEY/);
});

test('an unreadable .env is not silently ignored', () => {
  assert.equal(runConfig(undefined, 'environment-key', true).status, 1);
});
