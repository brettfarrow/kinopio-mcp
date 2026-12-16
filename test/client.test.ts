import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KinopioClient, safeResult } from '../src/client.js';
import { readConfig } from '../src/config.js';
import { createTools } from '../src/tools.js';

const key = 'test-private-key';
function mockClient(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  let now = 0;
  const calls: { url: string; init: RequestInit; time: number }[] = [];
  const client = new KinopioClient(key, {
    now: () => now,
    sleep: async ms => { now += ms; },
    fetch: (async (url, init) => {
      calls.push({ url: String(url), init: init!, time: now });
      return handler(String(url), init!);
    }) as typeof fetch,
  });
  return { client, calls, advance: (ms: number) => { now += ms; } };
}

test('configuration fails closed without exposing credentials', () => {
  assert.throws(() => readConfig({}), /KINOPIO_API_KEY/);
  assert.throws(() => readConfig({ KINOPIO_API_KEY: 'bad\nkey' }));
  assert.deepEqual(readConfig({ KINOPIO_API_KEY: ` ${key} ` }), { apiKey: key });
});

test('fixed origin, app authentication, redirect rejection, serialized pacing', async () => {
  const { client, calls } = mockClient(() => Response.json({ id: 'one' }));
  await Promise.all(Array.from({ length: 5 }, () => client.request('GET', '/space/one')));
  assert.deepEqual(calls.map(c => c.time), [0, 260, 520, 780, 1040]);
  assert.equal(calls[0].url, 'https://api.kinopio.club/space/one');
  assert.equal(new Headers(calls[0].init.headers).get('App-Authorization'), key);
  assert.equal(new Headers(calls[0].init.headers).get('Authorization'), null);
  assert.equal(calls[0].init.redirect, 'error');
  await assert.rejects(client.request('GET', 'https://evil.example'), /Unsupported/);
  assert.equal(calls.length, 5);
});

test('response allowlist removes nested secrets and redacts credential strings', () => {
  assert.deepEqual(safeResult({
    id: 'one', apiKey: key, collaboratorKey: 'share-secret', readOnlyKey: 'read-secret',
    users: [{ email: 'private@example.com' }],
    cards: [{ id: 'two', name: `text ${key}`, linkToSpaceCollaboratorKey: 'share', url: 'https://kinopio.club/a?collaboratorKey=secret' }],
  }, key), { id: 'one', cards: [{ id: 'two', name: 'text [REDACTED]', url: 'https://kinopio.club/a?collaboratorKey=[REDACTED]' }] });
});

test('allowlist keeps useful layout fields from cards, boxes, lists, and lines', () => {
  const card = { id: 'c', tilt: 3, counterIsVisible: true, counterValue: 2, listId: 'l', listPositionIndex: 1, frameId: 1,
    urlPreviewUrl: 'https://example.com', urlPreviewTitle: 'Example', urlPreviewDescription: 'About' };
  const box = { id: 'b', fill: 'filled', resizeHeight: '200', userId: 'private' };
  const line = { id: 'line', y: 40, color: '#000' };
  assert.deepEqual(safeResult({ id: 's', cards: [card], boxes: [box], lines: [line] }, key),
    { id: 's', cards: [card], boxes: [{ id: 'b', fill: 'filled', resizeHeight: '200' }], lines: [line] });
});

test('429 imposes shared cooldown, honors longer Retry-After, and never replays writes', async () => {
  let first = true;
  const { client, calls, advance } = mockClient(() => {
    if (first) { first = false; return new Response(key, { status: 429, headers: { 'Retry-After': '45' } }); }
    return Response.json({ id: 'ok' });
  });
  const results = await Promise.allSettled([client.request('POST', '/card', { name: 'hello' }), client.request('GET', '/user/spaces')]);
  assert.ok(results.every(r => r.status === 'rejected' && /45 seconds/.test(r.reason.message)));
  assert.equal(calls.length, 1);
  advance(45_000);
  await client.request('GET', '/card/ok');
  assert.equal(calls.length, 2);
});

test('429 without Retry-After enforces a 30-second minimum', async () => {
  const { client } = mockClient(() => new Response(null, { status: 429 }));
  await assert.rejects(client.request('GET', '/user/spaces'), /30 seconds/);
});

test('HTTP errors never expose upstream bodies', async () => {
  for (const status of [401, 403, 404, 500]) {
    const { client, calls } = mockClient(() => new Response(`sensitive ${key}`, { status }));
    await assert.rejects(client.request('PATCH', '/card', { id: 'one', name: 'x' }), error => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /sensitive|test-private-key/);
      return true;
    });
    assert.equal(calls.length, 1);
  }
});

test('a timed-out write has an unknown outcome and is not retried', async () => {
  let calls = 0;
  const client = new KinopioClient(key, {
    timeoutMs: 5,
    fetch: (async (_url, init) => {
      calls++;
      await new Promise((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('test timeout failed')), 100);
        init!.signal!.addEventListener('abort', () => { clearTimeout(timer); reject(new Error(key)); });
      });
      return Response.json({});
    }) as typeof fetch,
  });
  await assert.rejects(client.request('POST', '/card', {}), /outcome may be unknown/);
  assert.equal(calls, 1);
});

test('tool mappings, private creation, filtering, and sparse updates', async () => {
  const { client, calls } = mockClient((url) => {
    if (url.endsWith('/user/spaces') || url.endsWith('/user/group-spaces')) return Response.json([{ id: 's', name: 'Ideas' }, { id: 'b', name: 'Other' }]);
    if (url.includes('/card/')) return Response.json({ id: 'c', spaceId: 's' });
    return Response.json({ id: 'created' });
  });
  const tools = createTools(client);
  const invoke = async (name: string, input: unknown) => {
    const tool = tools.find(t => t.name === name)!;
    return tool.run(tool.schema.parse(input));
  };
  assert.deepEqual(await invoke('list_spaces', { query: 'IDEA' }), [{ id: 's', name: 'Ideas' }]);
  await invoke('list_spaces', { source: 'group' });
  assert.ok(calls.at(-1)!.url.endsWith('/user/group-spaces'));
  const examples: [string, object, string, string][] = [
    ['get_space', { spaceId: 's' }, 'GET', '/space/s'],
    ['get_card', { cardId: 'c' }, 'GET', '/card/c'],
    ['search_cards', { query: 'Text' }, 'POST', '/card/search'],
    ['create_space', { name: 'Private' }, 'POST', '/space'],
    ['update_space', { id: 's', note: '' }, 'PATCH', '/space'],
    ['create_card', { spaceId: 's', name: 'Card' }, 'POST', '/card'],
    ['update_card', { id: 'c', name: 'Edited' }, 'PATCH', '/card'],
    ['create_connection', { spaceId: 's', startItemId: 'a', endItemId: 'b', color: '#fff' }, 'POST', '/connection'],
    ['update_connection', { id: 'link', name: 'Label' }, 'PATCH', '/connection'],
  ];
  for (const [name, input, method, path] of examples) {
    await invoke(name, input);
    const last = calls.at(-1)!;
    assert.equal(last.url, `https://api.kinopio.club${path}`);
    assert.equal(last.init.method, method);
    if (method !== 'GET') assert.deepEqual(JSON.parse(String(last.init.body)), name === 'create_space' ? { ...input, privacy: 'private' } : input);
  }
  const count = calls.length;
  for (const input of [{ id: 'c' }, { id: 'c', isRemoved: true }, { id: 'c', spaceId: 'another' }, { id: '../escape', name: 'x' }, { id: 'c', x: 10.5 }]) {
    await assert.rejects(invoke('update_card', input));
  }
  assert.equal(calls.length, count);
  assert.equal(tools.length, 31);
});

test('connections cannot join cards outside the specified space', async () => {
  const { client, calls } = mockClient(() => Response.json({ id: 'card', spaceId: 'different' }));
  const tool = createTools(client).find(t => t.name === 'create_connection')!;
  await assert.rejects(tool.run(tool.schema.parse({ spaceId: 's', startItemId: 'a', endItemId: 'b', color: 'red' })), /Both cards/);
  assert.ok(calls.every(call => call.init.method === 'GET'));
});

test('card deletion sends only the ID to the recoverable removal endpoint', async () => {
  for (const response of [new Response(null, { status: 204 }), Response.json([1, [{ id: 'c', isRemoved: true }]])]) {
    const { client, calls } = mockClient(() => response);
    const tool = createTools(client).find(t => t.name === 'delete_card')!;
    assert.deepEqual(await tool.run(tool.schema.parse({ id: 'c' })), { id: 'c', isRemoved: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.kinopio.club/card');
    assert.equal(calls[0].init.method, 'DELETE');
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { id: 'c' });
    for (const input of [{}, { id: '' }, { id: '../c' }, { id: 'c', permanent: true }]) {
      assert.equal(tool.schema.safeParse(input).success, false);
    }
  }
});

test('deletion permission failure explains scope and never reports success or retries', async () => {
  for (const status of [401, 403]) {
    const { client, calls } = mockClient(() => new Response(key, { status }));
    const tool = createTools(client).find(t => t.name === 'delete_card')!;
    await assert.rejects(tool.run({ id: 'c' }), /delete scope/);
    assert.equal(calls.length, 1);
  }
});

test('ambiguous deletion failures are not automatically retried', async () => {
  const { client, calls } = mockClient(() => { throw new Error('connection lost'); });
  const tool = createTools(client).find(t => t.name === 'delete_card')!;
  await assert.rejects(tool.run({ id: 'c' }), /outcome may be unknown/);
  assert.equal(calls.length, 1);
});

function toolCaller(client: KinopioClient) {
  const tools = createTools(client);
  return async (name: string, input: object = {}) => {
    const tool = tools.find(t => t.name === name)!;
    return tool.run(tool.schema.parse(input));
  };
}

test('group filtering preserves memberships without exposing group members or credentials', async () => {
  const group = { id: 'g', name: 'Sample Group', users: [{ name: 'private' }], groupUser: { role: 'admin' } };
  const { client, calls } = mockClient(url => Response.json(url.endsWith('/user/groups') ? [group] : [
    { name: 'Example', groups: [group], collaboratorKey: 'secret' },
    { name: 'Example', groups: [] }, { name: 'Other', groups: [group] },
  ]));
  const invoke = toolCaller(client);
  const groups = [{ id: 'g', name: 'Sample Group' }];
  assert.deepEqual(await invoke('list_groups'), groups);
  assert.deepEqual(await invoke('list_spaces', { source: 'group', groupId: 'g', query: 'exa' }), [{ name: 'Example', groups }]);
  await assert.rejects(invoke('list_spaces', { source: 'favorites', groupId: 'g' }), /Group filtering/);
  assert.equal(calls.length, 2);
});

test('discovery routes encode tag names and keep backlink and todo results', async () => {
  const { client, calls } = mockClient(url => Response.json(url.includes('/card/by-link') ?
    { spaces: [{ id: 's', users: [{}] }], cards: [{ id: 'c' }] } : []));
  const invoke = toolCaller(client);
  const examples: [string, object, string][] = [
    ['list_groups', {}, '/user/groups'], ['list_tags', {}, '/user/tags'],
    ['list_todos', {}, '/user/todos'], ['get_inbox', {}, '/space/inbox'],
    ['get_cards_by_tag', { tagName: 'a/b #?' }, '/card/by-tag-name/a%2Fb%20%23%3F'],
    ['list_mentions', { type: 'user' }, '/user/at-user-mentions'],
    ['list_mentions', { type: 'date' }, '/user/at-date-mentions'],
    ['get_list', { listId: 'l' }, '/list/l'],
    ['list_spaces', { source: 'favorites' }, '/user/favorite-spaces'],
    ['list_spaces', { source: 'templates' }, '/user/template-spaces'],
    ['list_spaces', { source: 'hidden' }, '/user/hidden-spaces'],
    ['list_spaces', { source: 'removed' }, '/user/removed-spaces'],
  ];
  for (const [name, input, path] of examples) {
    await invoke(name, input);
    const last = calls.at(-1)!;
    assert.equal(last.url, 'https://api.kinopio.club' + path);
    assert.equal(last.init.method, 'GET');
    assert.equal(last.init.body, undefined);
  }
  assert.deepEqual(await invoke('get_space_backlinks', { spaceId: 's' }), { spaces: [{ id: 's' }], cards: [{ id: 'c' }] });
  assert.equal(calls.at(-1)!.url, 'https://api.kinopio.club/card/by-link-to-space/s');
  assert.deepEqual(safeResult({ todos: [{ boxes: [{ id: 'b', userId: 'hidden' }] }] }, key), { todos: [{ boxes: [{ id: 'b' }] }] });
});

test('board editing sends sparse payloads and unwrapped bulk arrays', async () => {
  const { client, calls } = mockClient(() => new Response(null, { status: 204 }));
  const invoke = toolCaller(client);
  const examples: [string, object, string, string][] = [
    ['add_to_inbox', { name: 'Idea' }, 'POST', '/card/to-inbox'],
    ['create_cards', { cards: [{ name: 'A', spaceId: 's', headerFontSize: 'l' }, { name: 'B', spaceId: 's' }] }, 'POST', '/card/multiple'],
    ['update_cards', { cards: [{ id: 'c', tilt: -10 }, { id: 'd', isLocked: false }] }, 'PATCH', '/card/multiple'],
    ['restore_card', { id: 'c' }, 'PATCH', '/card/restore'],
    ['create_box', { spaceId: 's', fill: 'empty' }, 'POST', '/box'],
    ['update_box', { id: 'b', color: 'red' }, 'PATCH', '/box'],
    ['delete_box', { id: 'b' }, 'DELETE', '/box'],
    ['create_list', { spaceId: 's', name: 'List' }, 'POST', '/list'],
    ['update_list', { spaceId: 's', id: 'l', frameId: 0 }, 'PATCH', '/list'],
    ['add_card_to_list', { id: 'c', listId: 'l', shouldPrepend: true }, 'PATCH', '/card/list'],
    ['remove_card_from_list', { id: 'c' }, 'DELETE', '/card/list'],
    ['delete_connection', { id: 'link' }, 'DELETE', '/connection'],
  ];
  for (const [name, input, method, path] of examples) {
    await invoke(name, input);
    const last = calls.at(-1)!;
    assert.equal(last.url, 'https://api.kinopio.club' + path);
    assert.equal(last.init.method, method);
    assert.deepEqual(JSON.parse(String(last.init.body)), 'cards' in input ? input.cards : input);
  }
  assert.equal(calls.length, examples.length);
});

test('invalid batches, identifiers, and empty patches fail before sending any request', async () => {
  const { client, calls } = mockClient(() => Response.json({}));
  const invoke = toolCaller(client);
  const invalid: [string, object][] = [
    ['update_cards', { cards: [{ id: 'a', name: 'valid' }, { id: 'b' }] }],
    ['create_cards', { cards: [] }], ['update_cards', { cards: [{ id: 'c', spaceId: 's' }] }],
    ['get_cards_by_tag', { tagName: '..' }], ['delete_box', { id: '../b' }],
    ['update_box', { id: 'b' }], ['update_list', { id: 'l', spaceId: 's' }],
    ['create_card', { name: 'Idea', spaceId: 's', headerFontSize: 'xl' }],
    ['delete_connection', { id: 'c', permanent: true }],
  ];
  for (const [name, input] of invalid) await assert.rejects(invoke(name, input));
  assert.equal(calls.length, 0);
});

test('list removal requires edit scope while permanent deletions require delete scope', async () => {
  const { client } = mockClient(() => new Response(null, { status: 403 }));
  const invoke = toolCaller(client);
  await assert.rejects(invoke('remove_card_from_list', { id: 'c' }), /app key scope/);
  for (const name of ['delete_box', 'delete_connection']) await assert.rejects(invoke(name, { id: 'c' }), /delete scope/);
});

test('box and list dimensions use string values on the wire while card widths stay numeric', async () => {
  const { client, calls } = mockClient(() => Response.json({}));
  const invoke = toolCaller(client);
  await invoke('update_box', { id: 'b', resizeHeight: 200, resizeWidth: 100 });
  await invoke('create_list', { spaceId: 's', resizeWidth: 120 });
  await invoke('update_card', { id: 'c', resizeWidth: 100 });
  assert.deepEqual(calls.map(call => JSON.parse(String(call.init.body))), [
    { id: 'b', resizeHeight: '200', resizeWidth: '100' },
    { spaceId: 's', resizeWidth: '120' },
    { id: 'c', resizeWidth: 100 },
  ]);
});
