// Live end-to-end checks against the real Dragontoons source.
// Run with: npm run test:live
import assert from 'node:assert/strict';
import { getCatalog, getShowBase, getSeriesEpisodes, extractStreams, getMovieBase, clearCache } from '../src/site.js';

const started = Date.now();
const step = async (name, fn) => {
  const t = Date.now();
  const result = await fn();
  console.log(`ok  ${name} (${Date.now() - t} ms)`);
  return result;
};

async function main() {
  clearCache();

  const popular = await step('catalog series/popular', () => getCatalog('series', 'popular'));
  assert.ok(popular.length > 0 && popular.length <= 100, 'popular catalogue should return 1..100 items');
  assert.ok(popular.every((item) => item.id.startsWith('dt_series_') && item.type === 'series'));
  assert.ok(popular.some((item) => item.poster), 'popular catalogue should contain posters');

  const movies = await step('catalog movie/movies', () => getCatalog('movie', 'movies'));
  assert.ok(movies.length > 0 && movies.every((item) => item.id.startsWith('dt_movie_') && item.type === 'movie'));

  const search = await step('catalog series/search doraemon', () => getCatalog('series', 'search', { search: 'doraemon' }));
  assert.ok(search.some((item) => item.id === 'dt_series_doraemon'), 'search should find Doraemon');
  console.log('    search top results:', search.slice(0, 3).map((item) => item.name).join(' | '));

  const base = await step('show metadata /show/doraemon', () => getShowBase('doraemon'));
  assert.equal(base.slug, 'doraemon');
  assert.ok(base.name && base.poster, 'show should have name and poster');
  assert.ok(base.refs.length > 0, 'show should list episode refs');
  assert.ok(base.aliases.length > 0, 'show should list extra "More Episodes" sources');

  const episodes = await step('series episode list', () => getSeriesEpisodes('doraemon'));
  assert.ok(episodes.length > 1000, `expected a full Doraemon episode list, got ${episodes.length}`);
  assert.ok(episodes.every((ep) => ep.id.startsWith('dt_series_doraemon:') && ep.season >= 0 && ep.episode > 0));
  console.log(`    ${episodes.length} episodes across ${new Set(episodes.map((ep) => ep.season)).size} Stremio seasons`);

  const episodeStreams = await step('episode streams /show/doraemon/0/1', () => extractStreams('/show/doraemon/0/1'));
  assert.ok(episodeStreams.streams.length > 0, 'episode should expose at least one stream');
  assert.ok(episodeStreams.streams.every((s) => /^https:\/\//.test(s.url)));
  console.log('    episode streams:', episodeStreams.streams.map((s) => `${s.label} ${s.kind}`).join(', '));

  const movieSlug = 'doraemon-nobita-s-dinosaur';
  const movie = await step(`movie metadata /watch/${movieSlug}`, () => getMovieBase(movieSlug));
  assert.equal(movie.slug, movieSlug);
  assert.ok(movie.name && movie.poster, 'movie should have name and poster');

  const movieStreams = await step(`movie streams /watch/${movieSlug}`, () => extractStreams('/watch/' + movieSlug));
  assert.ok(movieStreams.streams.length > 0, 'movie should expose at least one stream');
  console.log('    movie streams:', movieStreams.streams.map((s) => `${s.label} ${s.kind}`).join(', '));

  console.log(`\nLive smoke passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

main().catch((error) => {
  console.error('\nLive smoke FAILED:', error.stack || error);
  process.exitCode = 1;
});