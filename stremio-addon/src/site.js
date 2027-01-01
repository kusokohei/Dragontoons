import * as cheerio from 'cheerio';
import { configureHlsProxy, createProxyUrl, isProxyRateLimited } from './hlsproxy.js';
import {
  extractCards,
  extractFlight,
  findJsonValue,
  findJsonValues,
  flightReferences,
  parseJsonString,
} from './flight.js';

// Cloudflare in front of the source site rejects Node's default TLS fingerprint.
// wreq-js sends a real browser's TLS/HTTP2 fingerprint and is loaded lazily so the
// add-on still starts (using built-in fetch) if the native binding is unavailable.
let browserFetch = null;
let browserTransport = null;
if (process.env.DRAGONTOONS_HTTP_CLIENT !== 'node') {
  try {
    const wreq = await import('wreq-js');
    if (typeof wreq.fetch === 'function') {
      browserFetch = wreq.fetch;
      // A shared transport pools keep-alive connections across requests, which makes
      // fetching dozens of season pages for one show several times faster.
      if (typeof wreq.createTransport === 'function') {
        try {
          browserTransport = await wreq.createTransport({
            browser: 'chrome_149',
            os: 'windows',
            poolMaxIdlePerHost: 16,
          });
        } catch (error) {
          console.warn('[dragontoons] wreq-js transport unavailable, using per-request sessions:', error.message);
        }
      }
    }
  } catch (error) {
    console.warn('[dragontoons] wreq-js unavailable, falling back to Node fetch:', error.message);
  }
}

export const SITE_BASE = (process.env.DRAGONTOONS_BASE_URL || 'https://toonix.bond').replace(/\/+$/, '');
export const PAGE_SIZE = 100;

const USER_AGENT = process.env.DRAGONTOONS_USER_AGENT
  || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const COOKIE = process.env.DRAGONTOONS_COOKIE || '';

const TTL = {
  catalog: 15 * 60 * 1000,
  meta: 30 * 60 * 1000,
  stream: 2 * 60 * 1000,
};

const CHALLENGE_RE = /(just a moment|cf-challenge|challenge-platform|cf_chl_|enable javascript and cookies)/i;
const MEDIA_RE = /\.(m3u8|mpd|mp4|mkv|webm)(?![a-z0-9])/i;
const NOT_MEDIA_RE = /\.(jpe?g|png|webp|gif|svg|css|js|vtt|srt|html?|php|json|ts|zip)$/i;

export class SiteBlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SiteBlockedError';
  }
}

class TtlCache {
  constructor() {
    this.store = new Map();
    this.pending = new Map();
  }

  async wrap(key, ttlMs, fn) {
    const hit = this.store.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    if (this.pending.has(key)) return this.pending.get(key);
    const work = Promise.resolve()
      .then(fn)
      .then((value) => {
        this.store.set(key, { expires: Date.now() + ttlMs, value });
        return value;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }

  clear() {
    this.store.clear();
    this.pending.clear();
  }
}

export const cache = new TtlCache();

export function clearCache() {
  cache.clear();
}

// ---------------------------------------------------------------- HTTP

// Raw binary upstream fetch used by the HLS proxy (playlists and TS segments).
async function fetchBuffer(url, options = {}) {
  const timeout = options.timeout || 60000;
  const headers = options.headers || {};
  if (browserFetch) {
    const response = await browserFetch(url, {
      ...(browserTransport ? { transport: browserTransport } : { browser: 'chrome_149', os: 'windows' }),
      headers,
      redirect: 'follow',
      timeout,
    });
    if (response.status !== 200 && response.status !== 206) {
      throw new Error('HTTP ' + response.status + ' for ' + url);
    }
    return {
      buffer: Buffer.from(await response.arrayBuffer()),
      status: response.status,
      contentType: response.headers.get('content-type') || '',
      headers: response.headers,
      url: response.url || url,
    };
  }
  const response = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    status: response.status,
    contentType: response.headers.get('content-type') || '',
    headers: response.headers,
    url: response.url || url,
  };
}

// Streaming variant used by the HLS proxy so TS segments can be parsed as they
// arrive instead of waiting for the whole 12-15 MB file.
async function fetchStream(url, options = {}) {
  const timeout = options.timeout || 60000;
  const headers = options.headers || {};
  if (browserFetch) {
    const response = await browserFetch(url, {
      ...(browserTransport ? { transport: browserTransport } : { browser: 'chrome_149', os: 'windows' }),
      headers,
      redirect: 'follow',
      timeout,
    });
    if (response.status !== 200 && response.status !== 206) {
      throw new Error('HTTP ' + response.status + ' for ' + url);
    }
    const stream = response.body && typeof response.body.getReader === 'function' ? response.body : null;
    return {
      status: response.status,
      headers: response.headers,
      url: response.url || url,
      stream,
      ...(stream ? {} : { buffer: Buffer.from(await response.arrayBuffer()) }),
    };
  }
  const response = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
  return {
    status: response.status,
    headers: response.headers,
    url: response.url || url,
    stream: response.body,
  };
}

configureHlsProxy({ fetchBuffer, fetchStream });

async function fetchPage(pathOrUrl, options = {}) {
  const url = new URL(pathOrUrl, SITE_BASE + '/').toString();
  // wreq-js adds browser headers that match its TLS/HTTP2 profile; overriding
  // User-Agent or Accept there breaks that match and Cloudflare answers 403.
  const headers = {
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: options.referer || SITE_BASE + '/',
  };
  if (options.accept) headers.Accept = options.accept;
  if (!browserFetch) {
    headers['User-Agent'] = USER_AGENT;
    if (!headers.Accept) headers.Accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
  }
  if (COOKIE) headers.Cookie = COOKIE;

  const timeout = options.timeout || 20000;
  const maxAttempts = options.retries ?? 3;
  let response;
  let text;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      if (browserFetch) {
        response = await browserFetch(url, {
          ...(browserTransport ? { transport: browserTransport } : { browser: 'chrome_149', os: 'windows' }),
          headers,
          redirect: 'follow',
          timeout,
        });
      } else {
        response = await fetch(url, {
          headers,
          redirect: 'follow',
          signal: AbortSignal.timeout(timeout),
        });
      }
    } catch (error) {
      throw new Error(`Request failed for ${url}: ${error.message}`);
    }
    text = await response.text();

    // Rate limiting answers with 429/503; back off briefly and try again instead of
    // failing the page (which would silently drop a whole season of episodes).
    if ((response.status === 429 || response.status === 503) && attempt < maxAttempts - 1) {
      const retryAfter = Number(response.headers.get('retry-after'));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 3000)
        : 700 + attempt * 900;
      await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }
    break;
  }

  const blocked = response.status === 403 || response.status === 429 || response.status === 503
    || CHALLENGE_RE.test(text.slice(0, 5000));
  if (blocked) {
    throw new SiteBlockedError(`Dragontoons source returned a Cloudflare challenge (HTTP ${response.status})`);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return { url: response.url || url, text, status: response.status, headers: response.headers };
}

async function fetchJson(url) {
  const { text } = await fetchPage(url, { accept: 'application/json, text/plain, */*', timeout: 15000 });
  return JSON.parse(text);
}

// ---------------------------------------------------------------- small helpers

function uniqBy(items, keyOf) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalize(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function titleizeSlug(slug) {
  return slug.split('-').filter(Boolean).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

function cleanSeriesName(name) {
  return cleanText(name).replace(/\s*\[More Episodes[^\]]*\]\s*/i, '').trim();
}

function absoluteUrl(raw, base) {
  if (!raw) return null;
  let value = String(raw).trim().replace(/\\\//g, '/').replace(/&amp;/g, '&');
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export function isSafePublicUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.local') || host === '::1') return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return false;
    return true;
  } catch {
    return false;
  }
}

function isMediaUrl(url) {
  const path = String(url).split('#')[0].split('?')[0];
  return /^https?:/i.test(url) && !NOT_MEDIA_RE.test(path) && MEDIA_RE.test(String(url).split('#')[0]);
}

function qualityFrom(...texts) {
  for (const text of texts) {
    if (!text) continue;
    const match = /(?<![a-z0-9])(2160|1440|1080|720|576|540|480|360|240|144)(?=p|[^a-z0-9]|$)/i.exec(String(text));
    if (match) return match[1] === '2160' ? '4K' : match[1] + 'p';
    if (/(?<![a-z0-9])(4k|uhd)(?![a-z0-9])/i.test(String(text))) return '4K';
  }
  return 'Auto';
}

// ---------------------------------------------------------------- catalogue

function dedupeCards(cards) {
  return uniqBy(cards, (card) => card.href);
}

function resolveCardGenres(cards, refs) {
  return cards.map((card) => {
    if (card.genres.length === 1 && /^\$[0-9a-f]+$/i.test(card.genres[0])) {
      const genres = refs.get(card.genres[0].slice(1));
      return { ...card, genres: Array.isArray(genres) ? genres.filter((g) => typeof g === 'string') : [] };
    }
    return card;
  });
}

async function cardsFromPath(path, cacheKey, ttl = TTL.catalog) {
  return cache.wrap(cacheKey, ttl, async () => {
    const { text } = await fetchPage(path);
    const flight = extractFlight(text);
    if (!flight) return { cards: [], flight: '' };
    const cards = extractCards(flight);
    return { cards, flight };
  });
}

export async function getHomeCards() {
  const { cards, flight } = await cardsFromPath('/', 'page:home');
  return dedupeCards(resolveCardGenres(cards, flightReferences(flight)));
}

export async function getAllShows() {
  const { cards } = await cardsFromPath('/tv-shows', 'page:tv-shows');
  return dedupeCards(cards).filter((card) => card.type === 'SHOW');
}

export async function getAllMovies() {
  const { cards } = await cardsFromPath('/movies', 'page:movies');
  return dedupeCards(cards).filter((card) => card.type === 'MOVIE');
}

export async function getSearchIndex() {
  return cache.wrap('page:search-index', TTL.catalog, async () => {
    try {
      const { cards, flight } = await cardsFromPath('/search', 'page:search');
      const resolved = dedupeCards(resolveCardGenres(cards, flightReferences(flight)));
      if (resolved.length) return resolved;
    } catch (error) {
      console.warn('[dragontoons] /search failed, using separate catalogues:', error.message);
    }
    const [shows, movies] = await Promise.all([getAllShows(), getAllMovies()]);
    return dedupeCards([...shows, ...movies]);
  });
}

export async function findCard(slug, kind) {
  try {
    const cards = kind === 'SHOW' ? await getAllShows() : await getAllMovies();
    return cards.find((card) => card.slug === slug) || null;
  } catch {
    return null;
  }
}

async function searchCards(query, type) {
  const q = normalize(query);
  if (!q) return [];
  const wanted = type === 'movie' ? 'MOVIE' : 'SHOW';
  const tokens = q.split(' ').filter(Boolean);
  const scored = [];
  for (const card of await getSearchIndex()) {
    if (card.type !== wanted) continue;
    const title = normalize(card.title);
    const haystack = normalize([card.title, card.slug, ...card.aka].join(' '));
    if (!tokens.every((token) => haystack.includes(token))) continue;
    let score = 10;
    if (title === q) score = 100;
    else if (title.startsWith(q)) score = 60;
    else if (haystack.includes(q)) score = 40;
    scored.push({ card, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((entry) => entry.card);
}

export function cardId(card) {
  return (card.type === 'MOVIE' ? 'dt_movie_' : 'dt_series_') + card.slug;
}

function cardToPreview(card) {
  const preview = {
    id: cardId(card),
    type: card.type === 'MOVIE' ? 'movie' : 'series',
    name: card.title,
    poster: card.poster || undefined,
    posterShape: 'poster',
    releaseInfo: card.year ? String(card.year) : undefined,
  };
  if (card.genres.length) preview.genres = card.genres.slice(0, 8);
  return preview;
}

/**
 * Catalogues exposed by the add-on:
 *   series: popular, cartoons, anime, search
 *   movie:  cartoon-movies, anime-movies, search
 * ("series" and "movies" remain accepted as aliases for all shows / all movies.)
 */
export async function getCatalog(type, id, extra = {}) {
  const skip = Math.max(0, Math.min(100000, Number.parseInt(extra.skip, 10) || 0));
  let cards = [];

  if (id === 'search') {
    cards = await searchCards(extra.search || '', type);
  } else if (type === 'series' && id === 'popular') {
    try {
      cards = (await getHomeCards()).filter((card) => card.type === 'SHOW');
      if (!cards.length) cards = await getAllShows();
    } catch (error) {
      console.warn('[dragontoons] home catalogue failed, using all shows:', error.message);
      cards = await getAllShows();
    }
  } else if (type === 'series' && (id === 'cartoons' || id === 'series')) {
    cards = await getAllShows();
  } else if (type === 'series' && id === 'anime') {
    cards = (await getAllShows()).filter((card) => card.category === 'ANIME');
  } else if (type === 'movie' && (id === 'cartoon-movies' || id === 'movies')) {
    cards = await getAllMovies();
  } else if (type === 'movie' && id === 'anime-movies') {
    cards = (await getAllMovies()).filter((card) => card.category === 'ANIME');
  }

  return cards.slice(skip, skip + PAGE_SIZE).map(cardToPreview);
}

// ---------------------------------------------------------------- series metadata + episodes

function normalizeRefs(raw) {
  if (!Array.isArray(raw)) return [];
  const refs = [];
  for (const value of raw) {
    const parts = String(value).split('/');
    const season = Number(parts[0]);
    const episode = Number(parts[1]);
    if (Number.isInteger(season) && Number.isInteger(episode) && season >= 0 && episode > 0) {
      refs.push([season, episode]);
    }
  }
  return uniqBy(refs, (pair) => pair[0] + '/' + pair[1]);
}

function seasonNumbersInFlight(flight, source) {
  const re = new RegExp('"href":"/show/' + escapeRegExp(source) + '/(\\d+)"', 'g');
  const seasons = [];
  for (const match of flight.matchAll(re)) seasons.push(Number(match[1]));
  return [...new Set(seasons)].sort((a, b) => a - b);
}

function aliasesInFlight(flight, slug) {
  const re = new RegExp('"href":"/show/(' + escapeRegExp(slug) + '-[a-z0-9-]+)"', 'g');
  const aliases = [];
  for (const match of flight.matchAll(re)) {
    const context = flight.slice(Math.max(0, match.index - 1200), match.index + 1600);
    if (/More Episodes|Extra episodes/i.test(context)) aliases.push(match[1]);
  }
  return [...new Set(aliases)].slice(0, 6);
}

function extractPlot(flight) {
  const match = /"className":"[^"]*max-w-2xl[^"]*leading-relaxed[^"]*","children":("(?:[^"\\]|\\.)*")/.exec(flight);
  return match ? parseJsonString(match[1]) : null;
}

function extractShowGenres(flight) {
  const genres = [];
  const re = /"\$","span","([^"]+)",\{"className":"rounded-md bg-white\/10 px-2 py-0\.5 text-xs"/g;
  for (const match of flight.matchAll(re)) genres.push(match[1]);
  return [...new Set(genres)];
}

function yearFromFlight(flight) {
  const match = /"children":\["\\\(",(\d{4})/.exec(flight) || /"year":(\d{4})/.exec(flight);
  return match ? Number(match[1]) : null;
}

export async function getShowBase(slug) {
  return cache.wrap('show-base:' + slug, TTL.meta, async () => {
    const { text } = await fetchPage('/show/' + encodeURIComponent(slug));
    const $ = cheerio.load(text);
    const flight = extractFlight(text);

    const pageTitle = cleanText($('title').first().text());
    let name = pageTitle.replace(/\s*[·|]\s*Toonix\s*$/i, '').trim();
    const h1 = cleanText($('h1').first().text());
    if (!name) name = cleanText(h1.replace(/\s*\(\d{4}\)\s*$/, '')) || titleizeSlug(slug);
    const year = Number((h1.match(/\((\d{4})\)\s*$/) || [])[1]) || yearFromFlight(flight) || null;

    let description = cleanText($('meta[name="description"]').attr('content'));
    if (!description || /^Toonix is a clean, fast streaming platform/i.test(description)) {
      description = cleanText(extractPlot(flight));
    }

    const poster = $('img[class*="aspect-[2/3]"]').first().attr('src')
      || $('img[src*="image.tmdb.org"]').first().attr('src')
      || null;
    const background = $('img[class*="object-cover"]').first().attr('src') || poster;
    const genres = extractShowGenres(flight);
    const refs = normalizeRefs(findJsonValue(flight, 'episodeRefs'));
    const seasons = seasonNumbersInFlight(flight, slug);
    const aliases = aliasesInFlight(flight, slug);

    return {
      slug,
      name,
      h1,
      year,
      description: description || null,
      poster,
      background,
      genres,
      refs,
      seasons,
      aliases,
      sources: [
        { source: slug, primary: true },
        ...aliases.map((alias) => ({ source: alias, primary: false })),
      ],
    };
  });
}

function parseSeasonEpisodes(html, source, season) {
  const $ = cheerio.load(html);
  const prefix = '/show/' + source + '/' + season + '/';
  const episodes = new Map();
  $('a[href]').each((_, element) => {
    const $link = $(element);
    const href = ($link.attr('href') || '').split('?')[0].replace(/\/+$/, '');
    if (!href.startsWith(prefix)) return;
    const tail = href.slice(prefix.length);
    if (!/^\d+$/.test(tail)) return;
    const number = Number(tail);
    if (episodes.has(number)) return;
    const image = $link.find('img').first();
    const paragraphs = $link.find('p');
    const name = cleanText(paragraphs.first().text())
      || cleanText(image.attr('alt'))
      || 'Episode ' + number;
    const thumbnail = image.attr('src') || image.attr('data-src') || null;
    const duration = cleanText(paragraphs.eq(1).text()) || null;
    episodes.set(number, { episode: number, name, thumbnail, duration });
  });
  return [...episodes.values()].sort((a, b) => a.episode - b.episode);
}

async function fetchSeasonEpisodes(source, season) {
  return cache.wrap('season:' + source + ':' + season, TTL.meta, async () => {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { text } = await fetchPage('/show/' + encodeURIComponent(source) + '/' + season, { timeout: 30000 });
        return parseSeasonEpisodes(text, source, season);
      } catch (error) {
        lastError = error;
        if (error.name === 'SiteBlockedError') break;
      }
    }
    throw lastError;
  });
}

export function episodeVideoId(seriesSlug, episode) {
  return 'dt_series_' + seriesSlug + ':' + episode.source + ':' + episode.sourceSeason + ':' + episode.episode;
}

/**
 * Build the Stremio video list. A show may have extra "More Episodes" sources;
 * those get their own consecutive Stremio seasons, while each video ID remembers
 * the real source slug and source season so streams still resolve to the right page.
 */
// 6 keeps requests well under the source site's Cloudflare rate limit while still
// finishing a 45-page show in a couple of seconds with the pooled transport.
const SEASON_CONCURRENCY = 10;

export async function getSeriesEpisodes(seriesSlug) {
  return cache.wrap('series-episodes:' + seriesSlug, TTL.meta, async () => {
    const info = await getShowBase(seriesSlug);
    const refs = normalizeRefs(info.refs);
    const seasons = [...new Set([...info.seasons, ...refs.map((pair) => pair[0])])]
      .filter(Number.isInteger)
      .sort((a, b) => a - b);
    if (!seasons.length) return [];

    const pages = new Map();
    let cursor = 0;
    const worker = async () => {
      while (cursor < seasons.length) {
        const season = seasons[cursor++];
        try {
          pages.set(season, await fetchSeasonEpisodes(info.slug, season));
        } catch (error) {
          console.warn('[dragontoons] season failed:', info.slug, season, error.message);
          pages.set(season, []);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SEASON_CONCURRENCY, seasons.length) }, worker));

    const all = [];
    for (const season of seasons) {
      const seen = new Set();
      const episodeList = pages.get(season) || [];
      for (const episode of episodeList) {
        seen.add(episode.episode);
        all.push({
          source: info.slug,
          sourceSeason: season,
          season,
          episode: episode.episode,
          name: episode.name || 'Episode ' + episode.episode,
          thumbnail: episode.thumbnail || null,
          duration: episode.duration || null,
        });
      }
      for (const [refSeason, refEpisode] of refs) {
        if (refSeason !== season || seen.has(refEpisode)) continue;
        seen.add(refEpisode);
        all.push({
          source: info.slug,
          sourceSeason: season,
          season,
          episode: refEpisode,
          name: 'Episode ' + refEpisode,
          thumbnail: null,
          duration: null,
        });
      }
    }

    const videos = all.map((episode) => ({
      ...episode,
      id: episodeVideoId(seriesSlug, episode),
    }));
    const unique = uniqBy(videos, (episode) => episode.id);
    unique.sort((a, b) => a.season - b.season || a.episode - b.episode);
    return unique;
  });
}

// ---------------------------------------------------------------- movie metadata

export async function getMovieBase(slug) {
  return cache.wrap('movie-base:' + slug, TTL.meta, async () => {
    const card = await findCard(slug, 'MOVIE');
    let text = '';
    try {
      const page = await fetchPage('/watch/' + encodeURIComponent(slug));
      text = page.text;
    } catch (error) {
      if (!card) throw error;
      console.warn('[dragontoons] watch page failed, using catalogue card:', slug, error.message);
    }

    const $ = cheerio.load(text);
    const flight = extractFlight(text);
    const h1 = cleanText($('h1').first().text()).replace(/\s+/g, ' ');
    const name = (card && card.title) || h1.replace(/\s*\(\d{4}\)\s*$/, '') || titleizeSlug(slug);
    let description = cleanText(extractPlot(flight));
    if (!description) {
      const meta = cleanText($('meta[name="description"]').attr('content'));
      if (meta && !/^Toonix is a clean, fast streaming platform/i.test(meta)) description = meta;
    }
    const year = (card && card.year) || Number((h1.match(/\((\d{4})\)\s*$/) || [])[1]) || null;
    const poster = (card && card.poster)
      || /"poster":"(https:\/\/image\.tmdb\.org\/[^"]+)"/.exec(flight)?.[1]
      || null;
    const backgroundMatch = /"(?:src|poster)":"(https:\/\/image\.tmdb\.org\/t\/p\/(?:original|w1066[^"]*|w1920[^"]*)[^"]*)"/.exec(flight);
    const genres = (card && card.genres.length ? card.genres : []);
    if (!genres.length) {
      const match = /"genres":(\[[^\]]*\])/.exec(flight.slice(flight.indexOf('"showSlug"') >= 0 ? flight.indexOf('"showSlug"') : 0));
      if (match) {
        try {
          const parsed = JSON.parse(match[1]);
          if (Array.isArray(parsed)) genres.push(...parsed.filter((g) => typeof g === 'string'));
        } catch {
          // Ignore malformed genres.
        }
      }
    }

    return {
      slug,
      name,
      h1,
      year,
      description: description || null,
      poster,
      background: backgroundMatch?.[1] || poster,
      genres,
      category: card?.category || '',
    };
  });
}

// ---------------------------------------------------------------- stream extraction

function makeStream(url, label, kind, episodeLabel) {
  const quality = qualityFrom(label, url);
  return {
    url,
    label: cleanText(label) || 'Server',
    kind,
    quality,
    episodeLabel,
  };
}

async function hydraxStreams(url, label, episodeLabel) {
  try {
    const root = await fetchJson(url);
    const qualities = Array.isArray(root?.qualities) ? root.qualities : [];
    const streams = [];
    for (const quality of qualities) {
      const file = absoluteUrl(quality?.src, url);
      if (!file || !isSafePublicUrl(file) || !isMediaUrl(file)) continue;
      const qualityLabel = cleanText(quality.label);
      streams.push(makeStream(file, qualityLabel ? label + ' ' + qualityLabel : label, 'MP4', episodeLabel));
    }
    return streams;
  } catch (error) {
    console.warn('[dragontoons] hydrax failed:', error.message);
    return [];
  }
}

function mediaFromText(text, pageUrl) {
  const found = [];
  const normalized = text
    .replace(/\\\//g, '/')
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;/g, '&');

  const absoluteRe = /(?:https?:)?\/\/[^\s"'<>\\|,;()]+?\.(?:m3u8|mpd|mp4|mkv|webm)(?:[?/][^\s"'<>\\]*)?/gi;
  for (const match of normalized.matchAll(absoluteRe)) {
    const url = absoluteUrl(match[0], pageUrl);
    if (url && isSafePublicUrl(url) && isMediaUrl(url) && !/(trailer|preview|sprite|thumbnail|thumb)/i.test(url)) found.push(url);
  }
  const relativeRe = /(?:file|src|source|url|hls|stream)["']?\s*[:=]\s*["'](\/[^"'\s][^"'\s]*\.(?:m3u8|mpd|mp4)[^"'\s]*)["']/gi;
  for (const match of normalized.matchAll(relativeRe)) {
    const url = absoluteUrl(match[1], pageUrl);
    if (url && isSafePublicUrl(url) && isMediaUrl(url)) found.push(url);
  }
  return [...new Set(found)];
}

function iframeUrlsFromText(text, pageUrl) {
  const urls = [];
  for (const match of text.matchAll(/<iframe[^>]+?(?:data-(?:lazy-)?src|src)\s*=\s*["']([^"']+)["']/gi)) {
    const url = absoluteUrl(match[1], pageUrl);
    if (url && isSafePublicUrl(url)) urls.push(url);
  }
  return [...new Set(urls)];
}

async function probeForStreams(rawUrl, label, referer, episodeLabel, depth = 0, seen = new Set()) {
  const url = absoluteUrl(rawUrl, referer);
  if (!url || !isSafePublicUrl(url) || seen.has(url) || depth > 2) return [];
  seen.add(url);

  if (isMediaUrl(url)) {
    const kind = /\.m3u8(?:\?|$)/i.test(url) ? 'HLS' : 'MP4';
    return [makeStream(url, label, kind, episodeLabel)];
  }

  let page;
  try {
    page = await fetchPage(url, { referer, timeout: 12000, accept: '*/*' });
  } catch {
    return [];
  }
  const contentType = (page.headers.get('content-type') || '').toLowerCase();
  if (contentType.startsWith('video/') && !contentType.includes('mpegurl')) {
    return [makeStream(url, label, 'MP4', episodeLabel)];
  }
  if (contentType.includes('mpegurl') || /^\s*#EXTM3U/.test(page.text)) {
    return [makeStream(url, label, 'HLS', episodeLabel)];
  }

  const streams = [];
  for (const mediaUrl of mediaFromText(page.text, page.url).slice(0, 8)) {
    streams.push(makeStream(mediaUrl, label, /\.m3u8(?:\?|$)/i.test(mediaUrl) ? 'HLS' : 'MP4', episodeLabel));
  }
  if (!streams.length && depth < 2) {
    for (const iframe of iframeUrlsFromText(page.text, page.url).slice(0, 3)) {
      streams.push(...await probeForStreams(iframe, label, page.url, episodeLabel, depth + 1, seen));
    }
  }
  return streams;
}

async function resolvePlayableSource(raw, label, referer, episodeLabel, seen) {
  const url = absoluteUrl(raw, referer);
  if (!url || !isSafePublicUrl(url)) return [];
  if (/\/api\/hydrax\//i.test(url)) return hydraxStreams(url, label, episodeLabel);
  if (/\/api\/stream\//i.test(url) || /\.m3u8(?:\?|$)/i.test(url)) {
    return [makeStream(url, label, 'HLS', episodeLabel)];
  }
  if (isMediaUrl(url)) {
    return [makeStream(url, label, /\.m3u8(?:\?|$)/i.test(url) ? 'HLS' : 'MP4', episodeLabel)];
  }
  return probeForStreams(url, label, referer, episodeLabel, 0, seen);
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Fetch an episode or movie player page and extract every playable source from
 * the site's own player payload (legacySrc, fastSrc, servers, hydrax, embeds).
 */
export async function extractStreams(pageUrl) {
  const page = await fetchPage(pageUrl, { referer: SITE_BASE + '/' });
  const text = page.text;
  const flight = extractFlight(text);
  const $ = cheerio.load(text);
  const episodeLabel = cleanText($('h1').first().text()) || cleanText($('title').first().text()).replace(/\s*[·|]\s*Toonix\s*$/i, '');

  const streams = [];
  const seenUrls = new Set();
  const add = (stream) => {
    if (!stream || seenUrls.has(stream.url)) return;
    seenUrls.add(stream.url);
    streams.push({ ...stream, episodeLabel: stream.episodeLabel || episodeLabel });
  };

  // The first servers array with player-shaped objects is the one for this page.
  const serverLists = findJsonValues(flight, 'servers').filter(Array.isArray);
  const servers = serverLists.find((list) => list.some((server) => server && typeof server === 'object'
    && ('src' in server || 'versions' in server || 'embedSrc' in server))) || [];

  const directKeys = ['legacySrc', 'fastSrc'];
  for (const key of directKeys) {
    const values = findJsonValues(flight, key).filter((value) => typeof value === 'string' && value.trim());
    for (const value of values) {
      const resolved = await resolvePlayableSource(value, key === 'legacySrc' ? 'Legacy' : 'Fast', SITE_BASE + '/', episodeLabel, new Set());
      for (const stream of resolved) add(stream);
    }
  }

  const serverTasks = servers.map(async (server, index) => {
    if (!server || typeof server !== 'object') return [];
    const key = cleanText(server.key);
    const baseLabel = !key ? 'Server ' + (index + 1) : key.toLowerCase() === 'legacy' ? 'Legacy' : key;
    const sources = [];
    if (Array.isArray(server.versions)) {
      for (const version of server.versions) {
        if (!version || typeof version !== 'object') continue;
        const src = cleanText(version.src);
        if (!src) continue;
        const versionLabel = cleanText(version.label);
        const label = !versionLabel || /^(default|auto)$/i.test(versionLabel) ? baseLabel : baseLabel + ' ' + versionLabel;
        if (!sources.some((entry) => entry.src === src && entry.label === label)) sources.push({ src, label });
      }
    }
    const main = cleanText(server.src);
    if (main && !sources.some((entry) => entry.src === main)) sources.push({ src: main, label: baseLabel });

    const resolved = [];
    for (const source of sources) {
      const found = await resolvePlayableSource(source.src, source.label, SITE_BASE + '/', episodeLabel, new Set());
      resolved.push(...found);
    }
    if (!resolved.length && cleanText(server.embedSrc)) {
      resolved.push(...await probeForStreams(server.embedSrc, baseLabel, SITE_BASE + '/', episodeLabel, 0, new Set()));
    }
    return resolved;
  });
  for (const batch of await Promise.all(serverTasks)) {
    for (const stream of batch) add(stream);
  }

  // Fallback for pages that do not use the player payload: iframes, video tags, inline scripts.
  if (!streams.length) {
    const media = mediaFromText(text, page.url);
    for (const mediaUrl of media.slice(0, 8)) {
      add(makeStream(mediaUrl, 'Site', /\.m3u8(?:\?|$)/i.test(mediaUrl) ? 'HLS' : 'MP4', episodeLabel));
    }
    const iframes = uniqBy([...$('iframe').map((_, element) => $(element).attr('src') || $(element).attr('data-src')).get().filter(Boolean), ...iframeUrlsFromText(text, page.url)], (url) => url);
    for (const iframe of iframes.slice(0, 4)) {
      const found = await probeForStreams(iframe, 'Embed', page.url, episodeLabel, 1, new Set());
      for (const stream of found) add(stream);
    }
  }

  return { episodeLabel, streams };
}

function qualityFromResolution(width, height) {
  if (width >= 3600 || height >= 2000) return '4K';
  if (width >= 2400 || height >= 1350) return '1440p';
  if (width >= 1800 || height >= 1000) return '1080p';
  if (width >= 1200 || height >= 680) return '720p';
  if (width >= 800 || height >= 450) return '480p';
  if (width >= 600 || height >= 330) return '360p';
  if (width >= 400 || height >= 220) return '240p';
  return height > 0 ? `${height}p` : 'Auto';
}

function qualityScore(quality) {
  if (quality === '4K') return 2160;
  const match = /(\d{3,4})p/i.exec(String(quality || ''));
  return match ? Number(match[1]) : 0;
}

async function expandHlsQualities(stream) {
  if (stream.kind !== 'HLS' || stream.quality !== 'Auto') return [stream];
  // Avoid probing workers.dev playlists from the server when rate-limited.
  if (isProxyRateLimited() && /\.workers\.dev/i.test(stream.url)) return [stream];
  try {
    const page = await fetchPage(stream.url, { referer: SITE_BASE + '/', timeout: 3500, retries: 1, accept: '*/*' });
    const text = page.text || '';
    if (!/#EXT-X-STREAM-INF/i.test(text)) return [stream];
    const hasSeparateAudio = /#EXT-X-MEDIA:[^\n]*URI=/i.test(text);
    const lines = text.split(/\r?\n/);
    const variants = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!/^#EXT-X-STREAM-INF:/i.test(line)) continue;
      const resMatch = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
      const bwMatch = /BANDWIDTH=(\d+)/i.exec(line);
      let j = i + 1;
      while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('#'))) j++;
      const uri = lines[j]?.trim();
      const abs = uri ? absoluteUrl(uri, page.url) : null;
      if (resMatch && abs) {
        const w = Number(resMatch[1]);
        const h = Number(resMatch[2]);
        const bw = bwMatch ? Number(bwMatch[1]) : 0;
        variants.push({ quality: qualityFromResolution(w, h), bw, url: abs });
      }
      i = j;
    }
    if (!variants.length) return [stream];
    variants.sort((a, b) => qualityScore(b.quality) - qualityScore(a.quality) || b.bw - a.bw);
    if (hasSeparateAudio || variants.length === 1) {
      return [{ ...stream, quality: variants[0].quality }];
    }
    const seenQ = new Set();
    const out = [];
    for (const v of variants) {
      if (seenQ.has(v.quality)) continue;
      seenQ.add(v.quality);
      out.push({ ...stream, url: v.url, quality: v.quality });
    }
    return out;
  } catch {
    return [stream];
  }
}

async function getStreamsForPage(pageUrl, cacheKey) {
  return cache.wrap(cacheKey, TTL.stream, async () => {
    const result = await extractStreams(pageUrl);
    const expanded = await Promise.all(result.streams.map(expandHlsQualities));
    return { episodeLabel: result.episodeLabel, streams: expanded.flat() };
  });
}

// ---------------------------------------------------------------- public resource handlers

export function parseMediaId(id) {
  if (typeof id !== 'string') return null;
  if (id.startsWith('dt_movie_')) return { kind: 'movie', slug: id.slice('dt_movie_'.length) };
  if (id.startsWith('dt_series_')) {
    const parts = id.slice('dt_series_'.length).split(':');
    if (parts.length >= 4) {
      const [slug, source, season, episode] = parts;
      const seasonNumber = Number(season);
      const episodeNumber = Number(episode);
      if (!slug || !source || !Number.isInteger(seasonNumber) || !Number.isInteger(episodeNumber)) return null;
      return { kind: 'series', slug, source, season: seasonNumber, episode: episodeNumber };
    }
    if (parts.length === 1 && parts[0]) return { kind: 'series', slug: parts[0] };
  }
  return null;
}

export async function getMeta(type, id) {
  const parsed = parseMediaId(id);
  if (!parsed) return null;
  if (type === 'movie' && parsed.kind === 'movie') {
    const [base, card] = await Promise.all([getMovieBase(parsed.slug), findCard(parsed.slug, 'MOVIE')]);
    const name = base.name || card?.title || titleizeSlug(parsed.slug);
    const year = base.year || card?.year || null;
    return {
      id,
      type: 'movie',
      name,
      poster: base.poster || card?.poster || undefined,
      posterShape: 'poster',
      background: base.background || base.poster || card?.poster || undefined,
      description: base.description || undefined,
      releaseInfo: year ? String(year) : undefined,
      year: year || undefined,
      genres: (base.genres.length ? base.genres : card?.genres) || undefined,
    };
  }
  if (type === 'series' && parsed.kind === 'series') {
    const [base, episodes, card] = await Promise.all([
      getShowBase(parsed.slug),
      getSeriesEpisodes(parsed.slug),
      findCard(parsed.slug, 'SHOW'),
    ]);
    const name = cleanSeriesName(card?.title || base.name || titleizeSlug(parsed.slug));
    const year = (card && card.year) || base.year || null;
    return {
      id,
      type: 'series',
      name,
      poster: card?.poster || base.poster || undefined,
      posterShape: 'poster',
      background: base.background || card?.poster || base.poster || undefined,
      description: base.description || undefined,
      releaseInfo: year ? String(year) : undefined,
      year: year || undefined,
      genres: (card?.genres?.length ? card.genres : base.genres.length ? base.genres : undefined),
      videos: episodes.map((episode) => ({
        id: episode.id,
        title: episode.name,
        season: episode.season,
        episode: episode.episode,
        number: episode.episode,
        thumbnail: episode.thumbnail || undefined,
        overview: episode.duration ? 'Duration: ' + episode.duration : undefined,
      })),
    };
  }
  return null;
}

export async function getStreams(type, id, options = {}) {
  const parsed = parseMediaId(id);
  if (!parsed) return [];
  const baseUrl = options.baseUrl ? String(options.baseUrl).replace(/\/+$/, '') : '';

  let pageUrl;
  let cacheKey;
  if (type === 'movie' && parsed.kind === 'movie') {
    pageUrl = '/watch/' + encodeURIComponent(parsed.slug);
    cacheKey = 'stream:movie:' + parsed.slug;
  } else if (type === 'series' && parsed.kind === 'series' && parsed.source) {
    pageUrl = '/show/' + encodeURIComponent(parsed.source) + '/' + parsed.season + '/' + parsed.episode;
    cacheKey = 'stream:series:' + parsed.source + ':' + parsed.season + ':' + parsed.episode;
  } else {
    return [];
  }

  const { episodeLabel, streams } = await getStreamsForPage(pageUrl, cacheKey);
  const bingeGroup = 'dragontoons-' + [
    parsed.slug,
    parsed.source || 'movie',
    parsed.season ?? '',
    parsed.episode ?? '',
  ].join('-');
  const rateLimited = isProxyRateLimited();
  const out = [];
  for (const stream of streams) {
    const qSuffix = stream.quality && stream.quality !== 'Auto' ? ' ' + stream.quality : '';
    const title = (episodeLabel ? episodeLabel + '\n' : '') + stream.quality + ' • ' + stream.kind;
    // Long-segment legacy/fast streams from workers.dev go through the add-on's
    // HLS proxy, which splits them into ~2 s keyframe-aligned sub-segments so
    // seeking does not stall while a 40 s segment downloads.
    const proxyUrl = (!rateLimited && baseUrl) ? createProxyUrl(baseUrl, stream.url) : stream.url;
    const isProxied = proxyUrl !== stream.url;
    if (isProxied) {
      out.push({
        name: 'Dragontoons\n' + stream.label + qSuffix + ' (Fast Seek)',
        title,
        url: proxyUrl,
        behaviorHints: { bingeGroup },
      });
    }
    out.push({
      name: 'Dragontoons\n' + stream.label + qSuffix + (isProxied ? ' (Direct)' : ''),
      title,
      url: stream.url,
      behaviorHints: { bingeGroup },
    });
  }
  return out;
}

export const _test = {
  normalize,
  parseSeasonEpisodes,
  cleanSeriesName,
  qualityFrom,
  absoluteUrl,
  mediaFromText,
};