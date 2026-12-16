import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

test('missing key fails with a useful stderr message and clean stdout', () => {
  const result = spawnSync(process.execPath, ['dist/index.js'], {
    env: { ...process.env, KINOPIO_API_KEY: '' }, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /KINOPIO_API_KEY/);
});

test('stdio initialization, discovery, read/write calls, and strict validation', { timeout: 10_000 }, async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', resolve('test/mock-fetch.mjs'), resolve('dist/index.js')],
    env: { KINOPIO_API_KEY: 'test-key' }, stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += chunk; });
  const client = new Client({ name: 'kinopio-test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
    assert.equal(client.getServerVersion()?.version, version);
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 31);
    assert.equal(listed.tools.find(t => t.name === 'list_spaces')?.annotations?.readOnlyHint, true);
    assert.equal(listed.tools.find(t => t.name === 'update_card')?.annotations?.destructiveHint, true);
    for (const name of ['delete_box', 'delete_connection', 'remove_card_from_list', 'update_cards']) {
      assert.equal(listed.tools.find(t => t.name === name)?.annotations?.destructiveHint, true);
    }
    const groups = await client.callTool({ name: 'list_groups', arguments: {} });
    assert.deepEqual(groups.structuredContent, { result: [{ id: 'g', name: 'Projects' }] });
    assert.doesNotMatch(JSON.stringify(groups), /must-not-leak/);
    const read = await client.callTool({ name: 'list_spaces', arguments: {} });
    assert.deepEqual(read.structuredContent, { result: [{ id: 'space-one', name: 'Ideas' }] });
    assert.doesNotMatch(JSON.stringify(read), /must-not-leak/);
    const write = await client.callTool({ name: 'create_card', arguments: { spaceId: 'space-one', name: 'Hello' } });
    assert.deepEqual(write.structuredContent, { result: { id: 'card-one', spaceId: 'space-one', name: 'Hello' } });
    const deletionTool = listed.tools.find(t => t.name === 'delete_card')!;
    assert.equal(deletionTool.annotations?.readOnlyHint, false);
    assert.equal(deletionTool.annotations?.destructiveHint, true);
    assert.equal(deletionTool.annotations?.idempotentHint, true);
    const deleted = await client.callTool({ name: 'delete_card', arguments: { id: 'card-one' } });
    assert.deepEqual(deleted.structuredContent, { result: { id: 'card-one', isRemoved: true } });
    const invalidDelete = await client.callTool({ name: 'delete_card', arguments: { id: 'card-one', permanent: true } });
    assert.equal(invalidDelete.isError, true);
    const invalid = await client.callTool({ name: 'update_card', arguments: { id: 'card-one', isRemoved: true } });
    assert.equal(invalid.isError, true);
    const empty = await client.callTool({ name: 'update_card', arguments: { id: 'card-one' } });
    assert.equal(empty.isError, true);
  } finally {
    await client.close();
  }
  assert.equal(stderr, '');
});
