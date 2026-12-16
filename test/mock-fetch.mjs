// Test-only preload: the production entrypoint has no mock or origin override.
globalThis.fetch = async (url, init) => {
  if (String(url) === 'https://api.kinopio.club/user/groups' && init.method === 'GET') {
    return Response.json([{ id: 'g', name: 'Projects', users: [{ name: 'must-not-leak' }] }]);
  }
  if (String(url) === 'https://api.kinopio.club/user/spaces' && init.method === 'GET') {
    return Response.json([{ id: 'space-one', name: 'Ideas', collaboratorKey: 'must-not-leak' }]);
  }
  if (String(url) === 'https://api.kinopio.club/card' && init.method === 'POST') {
    const body = JSON.parse(init.body);
    return Response.json({ id: 'card-one', ...body, apiKey: 'must-not-leak' });
  }
  if (String(url) === 'https://api.kinopio.club/card' && init.method === 'DELETE') {
    if (JSON.stringify(JSON.parse(init.body)) !== JSON.stringify({ id: 'card-one' })) throw new Error('Unexpected delete body');
    return new Response(null, { status: 204 });
  }
  throw new Error('Unexpected test request');
};
