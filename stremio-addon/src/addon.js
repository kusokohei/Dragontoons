import { getCatalog, getMeta, getStreams } from './site.js';

export const ADDON_ID = 'community.dragontoons.stremio';
export const ADDON_VERSION = '1.1.0';

const skipExtra = { name: 'skip', isRequired: false };
const searchExtra = [
  { name: 'search', isRequired: true },
  { name: 'skip', isRequired: false },
];

export const CATALOGS = [
  { type: 'series', id: 'popular', name: 'Trending', extra: [skipExtra] },
  { type: 'series', id: 'cartoons', name: 'Cartoons', extra: [skipExtra] },
  { type: 'series', id: 'anime', name: 'Anime', extra: [skipExtra] },
  { type: 'series', id: 'search', name: 'Search', extra: searchExtra },
  { type: 'movie', id: 'cartoon-movies', name: 'Cartoon Movies', extra: [skipExtra] },
  { type: 'movie', id: 'anime-movies', name: 'Anime Movies', extra: [skipExtra] },
  { type: 'movie', id: 'search', name: 'Search', extra: searchExtra },
];

export function buildManifest(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return {
    id: ADDON_ID,
    version: ADDON_VERSION,
    name: 'Dragontoons',
    description: 'Cartoons and anime from Dragontoons: full series and movies with multi-server HLS and MP4 streams.',
    logo: base + '/icon.png',
    background: base + '/icon.png',
    types: ['series', 'movie'],
    resources: ['catalog', 'meta', 'stream'],
    idPrefixes: ['dt_series_', 'dt_movie_'],
    catalogs: CATALOGS,
    behaviorHints: {
      adult: false,
    },
  };
}

/** Parse Stremio path extras such as "skip=100&search=doraemon". */
export function parseExtras(segment) {
  const extras = {};
  if (!segment) return extras;
  for (const pair of String(segment).split('&')) {
    if (!pair) continue;
    const index = pair.indexOf('=');
    const rawKey = index === -1 ? pair : pair.slice(0, index);
    const rawValue = index === -1 ? '' : pair.slice(index + 1);
    try {
      extras[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue.replace(/\+/g, ' '));
    } catch {
      extras[rawKey] = rawValue;
    }
  }
  return extras;
}

/**
 * Dispatch a Stremio resource request. Upstream failures return an empty but
 * valid resource so the Stremio UI stays usable instead of showing a hard error.
 */
export async function handleResource({ resource, type, id, extras = {}, baseUrl = '' }) {
  try {
    if (resource === 'catalog') {
      const metas = await getCatalog(type, id, extras);
      return { body: { metas }, cache: 'public, max-age=300' };
    }
    if (resource === 'meta') {
      const meta = await getMeta(type, id);
      return { body: { meta }, cache: meta ? 'public, max-age=300' : 'no-store' };
    }
    if (resource === 'stream') {
      const streams = await getStreams(type, id, { baseUrl });
      return { body: { streams }, cache: 'no-store' };
    }
    return { body: null, status: 404, cache: 'no-store' };
  } catch (error) {
    console.warn(`[dragontoons] ${resource} ${type}/${id} failed:`, error.name === 'SiteBlockedError' ? error.message : error.stack || error.message);
    if (resource === 'catalog') return { body: { metas: [] }, cache: 'no-store' };
    if (resource === 'meta') return { body: { meta: null }, cache: 'no-store' };
    if (resource === 'stream') return { body: { streams: [] }, cache: 'no-store' };
    return { body: null, status: 500, cache: 'no-store' };
  }
}

export function manifestUrl(baseUrl) {
  return String(baseUrl || '').replace(/\/+$/, '') + '/manifest.json';
}

export function installUrl(baseUrl) {
  return 'stremio://' + manifestUrl(baseUrl).replace(/^https?:\/\//i, '');
}