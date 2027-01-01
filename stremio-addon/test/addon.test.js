import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExtras, buildManifest } from '../src/addon.js';
import { _test, isSafePublicUrl, parseMediaId } from '../src/site.js';

test('parseExtras decodes Stremio path extras', () => {
  assert.deepEqual(parseExtras('skip=100&search=courage%20the%20coward'), {
    skip: '100',
    search: 'courage the coward',
  });
  assert.deepEqual(parseExtras('search=courage+the+coward'), { search: 'courage the coward' });
  assert.deepEqual(parseExtras(''), {});
});

test('parseMediaId understands series, episode and movie IDs', () => {
  assert.deepEqual(parseMediaId('dt_movie_doraemon-nobita-s-dinosaur'), {
    kind: 'movie',
    slug: 'doraemon-nobita-s-dinosaur',
  });
  assert.deepEqual(parseMediaId('dt_series_doraemon'), { kind: 'series', slug: 'doraemon' });
  assert.deepEqual(parseMediaId('dt_series_doraemon:doraemon-server-2:21:39'), {
    kind: 'series',
    slug: 'doraemon',
    source: 'doraemon-server-2',
    season: 21,
    episode: 39,
  });
  assert.equal(parseMediaId('tt1234567'), null);
  assert.equal(parseMediaId('dt_series_doraemon:doraemon:abc:1'), null);
});

test('manifest exposes series and movie catalogs with id prefixes', () => {
  const manifest = buildManifest('https://addon.example.com/');
  assert.equal(manifest.id, 'community.dragontoons.stremio');
  assert.deepEqual(manifest.types, ['series', 'movie']);
  assert.deepEqual(manifest.resources, ['catalog', 'meta', 'stream']);
  assert.deepEqual(manifest.idPrefixes, ['dt_series_', 'dt_movie_']);
  assert.equal(manifest.logo, 'https://addon.example.com/icon.png');
  const ids = manifest.catalogs.map((catalog) => `${catalog.type}:${catalog.id}`);
  for (const expected of ['series:popular', 'series:cartoons', 'series:anime', 'series:search', 'movie:cartoon-movies', 'movie:anime-movies', 'movie:search']) {
    assert.ok(ids.includes(expected), `missing catalog ${expected}`);
  }
  const searchCatalog = manifest.catalogs.find((c) => c.type === 'series' && c.id === 'search');
  assert.ok(searchCatalog.extra.some((e) => e.name === 'search' && e.isRequired));
});

test('qualityFrom picks the best quality hint', () => {
  assert.equal(_test.qualityFrom('1080p'), '1080p');
  assert.equal(_test.qualityFrom('Server 4K HDR'), '4K');
  assert.equal(_test.qualityFrom('Auto'), 'Auto');
  assert.equal(_test.qualityFrom('480'), '480p');
});

test('absoluteUrl resolves relative URLs and rejects other schemes', () => {
  assert.equal(_test.absoluteUrl('/api/stream/s/abc?t=1', 'https://toonix.bond'), 'https://toonix.bond/api/stream/s/abc?t=1');
  assert.equal(_test.absoluteUrl('javascript:alert(1)', 'https://toonix.bond'), null);
  assert.equal(_test.absoluteUrl('', 'https://toonix.bond'), null);
});

test('isSafePublicUrl blocks local and private hosts', () => {
  assert.equal(isSafePublicUrl('https://toonix.bond/show/doraemon'), true);
  assert.equal(isSafePublicUrl('http://127.0.0.1:7000/'), false);
  assert.equal(isSafePublicUrl('http://192.168.1.5/x'), false);
  assert.equal(isSafePublicUrl('http://localhost/x'), false);
  assert.equal(isSafePublicUrl('ftp://example.com/x'), false);
});

test('mediaFromText finds absolute, escaped and relative media URLs', () => {
  const html = `
    <script>window.__P = {"src":"https:\\/\\/cdn.example.com\\/hls\\/master.m3u8?token=1"}</script>
    <script>const file = "/media/file.mp4";</script>
    <img src="https://cdn.example.com/poster.jpg">
  `;
  const found = _test.mediaFromText(html, 'https://toonix.bond/watch/x');
  assert.ok(found.includes('https://cdn.example.com/hls/master.m3u8?token=1'));
  assert.ok(found.includes('https://toonix.bond/media/file.mp4'));
  assert.ok(!found.some((url) => url.endsWith('.jpg')));
});

test('parseSeasonEpisodes extracts ordered episode links', () => {
  const html = `
    <a href="/show/doraemon/0/2"><img src="https://img/2.jpg" alt="Ep 2"><p>Second</p><p>21 min</p></a>
    <a href="/show/doraemon/0/1"><img src="https://img/1.jpg" alt="Ep 1"><p>First</p><p>22 min</p></a>
    <a href="/show/doraemon/0/2">duplicate</a>
    <a href="/show/other/0/3">other show</a>
  `;
  assert.deepEqual(_test.parseSeasonEpisodes(html, 'doraemon', 0), [
    { episode: 1, name: 'First', thumbnail: 'https://img/1.jpg', duration: '22 min' },
    { episode: 2, name: 'Second', thumbnail: 'https://img/2.jpg', duration: '21 min' },
  ]);
});

test('cleanSeriesName strips the extra-sources suffix', () => {
  assert.equal(_test.cleanSeriesName('Doraemon [More Episodes - Server 2]'), 'Doraemon');
  assert.equal(_test.normalize('Crayon Shin-chan: Buri Buri'), 'crayon shin chan buri buri');
});