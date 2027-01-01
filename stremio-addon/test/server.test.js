import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, parseResourcePath } from '../server.js';

test('parseResourcePath splits catalog extras', () => {
  assert.deepEqual(parseResourcePath('/catalog/series/search/search=doraemon.json'), {
    resource: 'catalog',
    type: 'series',
    id: 'search',
    extras: { search: 'doraemon' },
  });
  assert.deepEqual(parseResourcePath('/meta/movie/dt_movie_abc.json'), {
    resource: 'meta',
    type: 'movie',
    id: 'dt_movie_abc',
    extras: {},
  });
  assert.equal(parseResourcePath('/nope'), null);
});

test('server serves landing, health and manifest without hitting the source', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await fetch(base + '/health').then((r) => r.json());
    assert.equal(health.status, 'ok');

    const manifestRes = await fetch(base + '/manifest.json');
    assert.equal(manifestRes.status, 200);
    assert.equal(manifestRes.headers.get('access-control-allow-origin'), '*');
    const manifest = await manifestRes.json();
    assert.equal(manifest.name, 'Dragontoons');
    assert.ok(manifest.logo.endsWith('/icon.png'));

    const landing = await fetch(base + '/');
    assert.equal(landing.status, 200);
    assert.match(await landing.text(), /Dragontoons/);

    const missing = await fetch(base + '/unknown');
    assert.equal(missing.status, 404);

    const icon = await fetch(base + '/icon.png');
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/png');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});