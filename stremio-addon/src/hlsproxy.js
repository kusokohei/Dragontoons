// HLS seek helper.
//
// The site's legacy/fast streams come from Cloudflare Workers as VOD playlists
// with huge MPEG-TS segments (~40 s, 12-15 MB each) served at ~0.5-2 MB/s.
// Players must download a whole segment before playback or a seek can start,
// so jumping to a new position stalls for 10-25 seconds. Those TS files really
// contain a keyframe every ~2 seconds, so this module proxies the streams:
//   * playlists are rewritten into ~2 s sub-segments split on keyframes,
//   * upstream segments are streamed and parsed progressively, so the first
//     sub-segment is served as soon as the second keyframe arrives (~0.5-1 MB),
//   * the next segments are prefetched into .cache/hls ahead of playback,
//     making sequential playback and nearby seeks start quickly.
//
// Node's fetch cannot talk to the workers' Cloudflare endpoints; site.js
// supplies a browser-fingerprinted fetch + streaming transport via wreq-js.
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CACHE_DIR = path.resolve(__dirname, '..', '.cache', 'hls');
const TS_PACKET = 188;
const TARGET_GOP_SECONDS = 2;
const PARSE_STEP_BYTES = 128 * 1024;
const PREFETCH_AHEAD = 1;
const SESSION_IDLE_MS = 45 * 60 * 1000;
const MAX_SESSIONS = 4;
const MAX_SESSION_DISK_BYTES = 120 * 1024 * 1024;

let upstreamFetch = null;
let upstreamStream = null;
let cacheDir = DEFAULT_CACHE_DIR;
const sessions = new Map();
let sweeper = null;
let rateLimitedUntil = 0;

export function isProxyRateLimited() {
  return Date.now() < rateLimitedUntil;
}

function noteUpstreamError(error) {
  if (error && /\bHTTP 429\b/.test(String(error.message || error))) {
    rateLimitedUntil = Date.now() + 2 * 60 * 1000;
    return true;
  }
  return false;
}

export function configureHlsProxy({ fetchBuffer, fetchStream, directory } = {}) {
  if (typeof fetchBuffer === 'function') upstreamFetch = fetchBuffer;
  if (typeof fetchStream === 'function') upstreamStream = fetchStream;
  if (directory) cacheDir = directory;
  if (!sweeper) {
    sweeper = setInterval(() => sweepSessions().catch(() => {}), 5 * 60 * 1000);
    sweeper.unref?.();
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cancelReader(reader) {
  if (!reader) return;
  try {
    const pending = reader.cancel();
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch {
    // Reader is already closed or released.
  }
}

function isAllowedHost(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.endsWith('.workers.dev');
  } catch {
    return false;
  }
}

export function isProxyCandidate(rawUrl) {
  try {
    return isAllowedHost(rawUrl) && /\/ep\//.test(new URL(rawUrl).pathname);
  } catch {
    return false;
  }
}

export function createProxyUrl(baseUrl, originalUrl) {
  if (!isProxyCandidate(originalUrl)) return originalUrl;
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base) return originalUrl;
  const id = randomBytes(12).toString('hex');
  const session = {
    id,
    originalUrl,
    createdAt: Date.now(),
    lastAccess: Date.now(),
    variants: [],
    variantsPromise: null,
    jobs: new Map(),
    disk: new Map(),
    diskBytes: 0,
    activeJobs: 0,
    urgent: 0,
    dir: path.join(cacheDir, id),
    dirReady: false,
  };
  sessions.set(id, session);
  evictOldSessions();
  if (upstreamFetch) {
    session.variantsPromise = loadVariants(session).catch(() => {
      session.variantsPromise = null;
    });
  }
  return `${base}/hls/${id}/index.m3u8`;
}

function evictOldSessions() {
  while (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.values().next().value;
    if (!oldest) break;
    dropSession(oldest.id);
  }
}

function dropSession(id) {
  const session = sessions.get(id);
  if (!session) return;
  sessions.delete(id);
  fs.rm(session.dir, { recursive: true, force: true }).catch(() => {});
}

async function sweepSessions() {
  const cutoff = Date.now() - SESSION_IDLE_MS;
  for (const session of [...sessions.values()]) {
    if (session.lastAccess < cutoff) dropSession(session.id);
  }
  try {
    const entries = await fs.readdir(cacheDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || sessions.has(entry.name)) continue;
      const full = path.join(cacheDir, entry.name);
      const stat = await fs.stat(full).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) await fs.rm(full, { recursive: true, force: true }).catch(() => {});
    }
  } catch {
    // Cache directory does not exist yet.
  }
}

// ---------------------------------------------------------------- playlist helpers

export function resolveUri(uri, baseUrl) {
  try {
    return new URL(uri, baseUrl).toString();
  } catch {
    return null;
  }
}

/**
 * Parse a master playlist and return its variant URLs in order.
 * Returns null when the playlist is a media playlist (has segments).
 */
export function parseMasterVariants(text, baseUrl) {
  if (!/#EXT-X-STREAM-INF/i.test(text)) return null;
  const lines = text.split(/\r?\n/);
  const variants = [];
  let pendingStreamInf = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#EXT-X-STREAM-INF/i.test(line)) {
      pendingStreamInf = line;
      continue;
    }
    if (line.startsWith('#')) {
      if (/^#EXTINF/i.test(line)) return null;
      continue;
    }
    if (pendingStreamInf) {
      const url = resolveUri(line, baseUrl);
      if (url) variants.push(url);
      pendingStreamInf = null;
    }
  }
  return variants;
}

/** Parse a media playlist into header attrs + segment list. */
export function parseMediaPlaylist(text, baseUrl) {
  const lines = text.split(/\r?\n/);
  const segments = [];
  let duration = null;
  let mediaSequence = 0;
  let endlist = false;
  let version = 3;
  let hasMapOrKey = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      duration = Number.parseFloat(line.slice(8).split(',')[0]) || 0;
      continue;
    }
    if (line.startsWith('#')) {
      if (/^#EXT-X-VERSION:/i.test(line)) version = Number.parseFloat(line.slice(14)) || 3;
      else if (/^#EXT-X-MEDIA-SEQUENCE:/i.test(line)) mediaSequence = Number.parseInt(line.slice(22), 10) || 0;
      else if (/^#EXT-X-ENDLIST/i.test(line)) endlist = true;
      else if (/^#EXT-X-(MAP|KEY|BYTERANGE)/i.test(line)) hasMapOrKey = true;
      continue;
    }
    if (duration !== null) {
      const url = resolveUri(line, baseUrl);
      if (url) segments.push({ duration, url });
      duration = null;
    }
  }
  return { segments, mediaSequence, endlist, version, hasMapOrKey };
}

export function shouldSplitSegment(segment) {
  if (!segment || segment.duration < 8) return false;
  try {
    const parsed = new URL(segment.url);
    return parsed.protocol === 'https:' && parsed.hostname.endsWith('.workers.dev');
  } catch {
    return false;
  }
}

/** How many ~2 s sub-segments we advertise for an upstream segment. */
export function plannedGopCount(duration) {
  return Math.max(1, Math.round(duration / TARGET_GOP_SECONDS));
}

// ---------------------------------------------------------------- TS parsing

function readPts(payload, offset) {
  const p = payload.subarray(offset, offset + 5);
  if (p.length < 5) return null;
  const value = ((p[0] >> 1) & 7) * 4294967296
    + ((p[1] << 22) >>> 0)
    + (((p[2] >> 1) & 0x7f) << 15)
    + (p[3] << 7)
    + ((p[4] >> 1) & 0x7f);
  return value / 90000;
}

/**
 * Split an MPEG-TS buffer into GOP byte ranges.
 * Each range starts at the TS packet that begins a keyframe PES (AUD + IDR)
 * and ends right before the next one. PAT/PMT packets are returned separately
 * so they can be repeated at the start of every generated sub-segment.
 * Works on partial buffers too: only GOPs followed by another observed keyframe
 * are reported, unless includeTail is set for the final GOP.
 */
export function parseTsGops(buffer, { includeTail = true } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < TS_PACKET || buffer[0] !== 0x47) return null;
  const packetCount = Math.floor(buffer.length / TS_PACKET);

  let pmtPid = null;
  let patPacket = null;
  for (let i = 0; i < packetCount && !pmtPid; i++) {
    const off = i * TS_PACKET;
    if (buffer[off] !== 0x47) continue;
    const pid = ((buffer[off + 1] & 0x1f) << 8) | buffer[off + 2];
    if (pid !== 0) continue;
    const afc = (buffer[off + 3] >> 4) & 3;
    let start = off + 4;
    if (afc & 2) start = off + 5 + buffer[off + 4];
    if (!(afc & 1) || !(buffer[off + 1] & 0x40)) continue;
    if (!patPacket) patPacket = buffer.subarray(off, off + TS_PACKET);
    const p = start + 1 + buffer[start];
    if (p + 8 > off + TS_PACKET) continue;
    const sectionLength = ((buffer[p + 1] & 0x0f) << 8) | buffer[p + 2];
    const end = p + 3 + sectionLength - 4;
    for (let q = p + 8; q + 4 <= end && q + 4 <= off + TS_PACKET; q += 4) {
      const program = ((buffer[q] & 0x1f) << 8) | buffer[q + 1];
      const pidValue = ((buffer[q + 2] & 0x1f) << 8) | buffer[q + 3];
      if (program !== 0 && pidValue) {
        pmtPid = pidValue;
        break;
      }
    }
  }
  if (!pmtPid) return null;

  let pmtPacket = null;
  let videoPid = null;
  for (let i = 0; i < packetCount && !videoPid; i++) {
    const off = i * TS_PACKET;
    if (buffer[off] !== 0x47) continue;
    const pid = ((buffer[off + 1] & 0x1f) << 8) | buffer[off + 2];
    if (pid !== pmtPid) continue;
    const afc = (buffer[off + 3] >> 4) & 3;
    let start = off + 4;
    if (afc & 2) start = off + 5 + buffer[off + 4];
    if (!(afc & 1) || !(buffer[off + 1] & 0x40)) continue;
    if (!pmtPacket) pmtPacket = buffer.subarray(off, off + TS_PACKET);
    const p = start + 1 + buffer[start];
    if (p + 12 > off + TS_PACKET) continue;
    const sectionLength = ((buffer[p + 1] & 0x0f) << 8) | buffer[p + 2];
    const end = Math.min(p + 3 + sectionLength - 4, off + TS_PACKET);
    const infoLength = ((buffer[p + 10] & 0x0f) << 8) | buffer[p + 11];
    for (let q = p + 12 + infoLength; q + 5 <= end;) {
      const streamType = buffer[q];
      const esPid = ((buffer[q + 1] & 0x1f) << 8) | buffer[q + 2];
      const esInfoLength = ((buffer[q + 3] & 0x0f) << 8) | buffer[q + 4];
      if ([0x1b, 0x24, 0x02].includes(streamType) && !videoPid) videoPid = esPid;
      q += 5 + esInfoLength;
    }
  }
  if (!videoPid || !patPacket || !pmtPacket) return null;

  const gops = [];
  let pesParts = [];
  let pesPacketStart = 0;

  const flushPes = () => {
    if (!pesParts.length) return;
    const pes = Buffer.concat(pesParts);
    pesParts = [];
    if (pes.length < 10 || pes[0] !== 0 || pes[1] !== 0 || pes[2] !== 1) return;
    const flags = pes[7];
    const pts = flags & 0x80 ? readPts(pes, 9) : null;
    let offset = 9 + pes[8];
    let keyframe = false;
    while (offset + 3 < pes.length) {
      if (pes[offset] === 0 && pes[offset + 1] === 0 && pes[offset + 2] === 1) {
        const type = pes[offset + 3] & 0x1f;
        if (type === 5) {
          keyframe = true;
          break;
        }
        offset += 4;
        continue;
      }
      offset += 1;
    }
    if (keyframe) gops.push({ packetStart: pesPacketStart, pts });
  };

  for (let i = 0; i < packetCount; i++) {
    const off = i * TS_PACKET;
    if (buffer[off] !== 0x47) continue;
    const pid = ((buffer[off + 1] & 0x1f) << 8) | buffer[off + 2];
    if (pid !== videoPid) continue;
    const pusi = (buffer[off + 1] & 0x40) !== 0;
    const afc = (buffer[off + 3] >> 4) & 3;
    let start = off + 4;
    if (afc & 2) start = off + 5 + buffer[off + 4];
    if (!(afc & 1)) continue;
    const payload = buffer.subarray(start, off + TS_PACKET);
    if (pusi) {
      flushPes();
      pesPacketStart = i;
    }
    pesParts.push(payload);
  }
  flushPes();

  if (!gops.length) return null;
  const slices = [];
  for (let index = 0; index < gops.length; index++) {
    if (index + 1 >= gops.length && !includeTail) break;
    const next = index + 1 < gops.length ? gops[index + 1].packetStart : packetCount;
    slices.push({
      start: gops[index].packetStart * TS_PACKET,
      end: next * TS_PACKET,
      complete: index + 1 < gops.length,
    });
  }
  return {
    slices,
    patPmt: [patPacket, pmtPacket],
    videoPid,
    keyframes: gops.length,
  };
}

// ---------------------------------------------------------------- upstream + progressive segment jobs

async function fetchUpstream(url, options = {}) {
  if (!upstreamFetch) throw new Error('HLS proxy upstream is not configured');
  try {
    return await upstreamFetch(url, options);
  } catch (error) {
    noteUpstreamError(error);
    throw error;
  }
}

async function fetchUpstreamStream(url, options = {}) {
  try {
    if (!upstreamStream) {
      // Fall back to a buffered request when streaming is unavailable.
      const result = await fetchUpstream(url, options);
      return { ...result, stream: null };
    }
    return await upstreamStream(url, options);
  } catch (error) {
    noteUpstreamError(error);
    throw error;
  }
}

async function loadPlaylist(session, url) {
  const result = await fetchUpstream(url, { timeout: 25000 });
  const text = Buffer.isBuffer(result.buffer) ? result.buffer.toString('utf8') : String(result.text || '');
  return { text, finalUrl: result.url || url };
}

async function ensureSessionDir(session) {
  if (!session.dirReady) {
    await fs.mkdir(session.dir, { recursive: true });
    session.dirReady = true;
  }
}

function jobKey(variant, segIndex) {
  return variant.index + ':' + segIndex;
}

function notifyJob(job) {
  for (const waiter of [...job.waiters]) waiter();
}

function waitForJob(job, predicate) {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (job.error) {
        job.waiters.delete(check);
        reject(job.error);
        return true;
      }
      if (predicate(job)) {
        job.waiters.delete(check);
        resolve(job);
        return true;
      }
      return false;
    };
    if (check()) return;
    job.waiters.add(check);
  });
}

async function evictIfNeeded(session, keepKey) {
  while (session.diskBytes > MAX_SESSION_DISK_BYTES && session.disk.size > 1) {
    let victim = null;
    for (const [key, entry] of session.disk) {
      if (key === keepKey) continue;
      if (!victim || entry.lastUsed < victim.entry.lastUsed) victim = { key, entry };
    }
    if (!victim) break;
    session.disk.delete(victim.key);
    session.diskBytes -= victim.entry.bytes;
    const job = session.jobs.get(victim.key);
    if (job) {
      job.evicted = true;
      session.jobs.delete(victim.key);
    }
    await fs.rm(victim.entry.file, { force: true }).catch(() => {});
    await fs.rm(victim.entry.file + '.json', { force: true }).catch(() => {});
  }
}

function makeJob(session, variant, segIndex) {
  const segment = variant.playlist.segments[segIndex];
  const job = {
    key: jobKey(variant, segIndex),
    variant,
    segIndex,
    url: segment.url,
    duration: segment.duration,
    chunks: [],
    received: 0,
    total: null,
    tsParser: createIncrementalTsParser(),
    slices: [],
    patPmt: [],
    complete: false,
    error: null,
    evicted: false,
    file: null,
    waiters: new Set(),
    lastUsed: Date.now(),
    done: null,
  };
  session.jobs.set(job.key, job);
  session.activeJobs += 1;
  job.done = pumpJob(session, job).catch((error) => {
    job.error = error instanceof Error ? error : new Error(String(error));
    notifyJob(job);
  }).finally(() => {
    session.activeJobs = Math.max(0, session.activeJobs - 1);
  });
  return job;
}

function createIncrementalTsParser() {
  return {
    pmtPid: null,
    patPacket: null,
    pmtPacket: null,
    videoPid: null,
    gops: [],
    pesParts: [],
    pesPacketStart: 0,
    packetIndex: 0,
    carry: Buffer.alloc(0),
  };
}

function feedTsParser(state, chunk, includeTail = false) {
  const input = state.carry.length ? Buffer.concat([state.carry, chunk]) : chunk;
  const packetCount = Math.floor(input.length / TS_PACKET);
  const consumed = packetCount * TS_PACKET;
  state.carry = consumed < input.length ? Buffer.from(input.subarray(consumed)) : Buffer.alloc(0);

  const flushPes = () => {
    if (!state.pesParts.length) return;
    const pes = Buffer.concat(state.pesParts);
    state.pesParts = [];
    if (pes.length < 10 || pes[0] !== 0 || pes[1] !== 0 || pes[2] !== 1) return;
    const flags = pes[7];
    const pts = flags & 0x80 ? readPts(pes, 9) : null;
    let offset = 9 + pes[8];
    let keyframe = false;
    while (offset + 3 < pes.length) {
      if (pes[offset] === 0 && pes[offset + 1] === 0 && pes[offset + 2] === 1) {
        const type = pes[offset + 3] & 0x1f;
        if (type === 5) {
          keyframe = true;
          break;
        }
        offset += 4;
        continue;
      }
      offset += 1;
    }
    if (keyframe) state.gops.push({ packetStart: state.pesPacketStart, pts });
  };

  for (let i = 0; i < packetCount; i++) {
    const off = i * TS_PACKET;
    const absIdx = state.packetIndex++;
    if (input[off] !== 0x47) continue;
    const pid = ((input[off + 1] & 0x1f) << 8) | input[off + 2];

    if (state.pmtPid === null && pid === 0) {
      const afc = (input[off + 3] >> 4) & 3;
      let start = off + 4;
      if (afc & 2) start = off + 5 + input[off + 4];
      if ((afc & 1) && (input[off + 1] & 0x40) && start < off + TS_PACKET) {
        if (!state.patPacket) state.patPacket = Buffer.from(input.subarray(off, off + TS_PACKET));
        const p = start + 1 + input[start];
        if (p + 8 <= off + TS_PACKET) {
          const sectionLength = ((input[p + 1] & 0x0f) << 8) | input[p + 2];
          const end = p + 3 + sectionLength - 4;
          for (let q = p + 8; q + 4 <= end && q + 4 <= off + TS_PACKET; q += 4) {
            const program = ((input[q] & 0x1f) << 8) | input[q + 1];
            const pidValue = ((input[q + 2] & 0x1f) << 8) | input[q + 3];
            if (program !== 0 && pidValue) {
              state.pmtPid = pidValue;
              break;
            }
          }
        }
      }
    } else if (state.pmtPid !== null && state.videoPid === null && pid === state.pmtPid) {
      const afc = (input[off + 3] >> 4) & 3;
      let start = off + 4;
      if (afc & 2) start = off + 5 + input[off + 4];
      if ((afc & 1) && (input[off + 1] & 0x40) && start < off + TS_PACKET) {
        if (!state.pmtPacket) state.pmtPacket = Buffer.from(input.subarray(off, off + TS_PACKET));
        const p = start + 1 + input[start];
        if (p + 12 <= off + TS_PACKET) {
          const sectionLength = ((input[p + 1] & 0x0f) << 8) | input[p + 2];
          const end = Math.min(p + 3 + sectionLength - 4, off + TS_PACKET);
          const infoLength = ((input[p + 10] & 0x0f) << 8) | input[p + 11];
          for (let q = p + 12 + infoLength; q + 5 <= end;) {
            const streamType = input[q];
            const esPid = ((input[q + 1] & 0x1f) << 8) | input[q + 2];
            const esInfoLength = ((input[q + 3] & 0x0f) << 8) | input[q + 4];
            if ([0x1b, 0x24, 0x02].includes(streamType) && state.videoPid === null) {
              state.videoPid = esPid;
            }
            q += 5 + esInfoLength;
          }
        }
      }
    }

    if (state.videoPid !== null && pid === state.videoPid) {
      const pusi = (input[off + 1] & 0x40) !== 0;
      const afc = (input[off + 3] >> 4) & 3;
      let start = off + 4;
      if (afc & 2) start = off + 5 + input[off + 4];
      if ((afc & 1) && start < off + TS_PACKET) {
        const payload = Buffer.from(input.subarray(start, off + TS_PACKET));
        if (pusi) {
          flushPes();
          state.pesPacketStart = absIdx;
        }
        state.pesParts.push(payload);
      }
    }
  }

  if (includeTail) flushPes();
  if (!state.gops.length || !state.patPacket || !state.pmtPacket) return null;

  const slices = [];
  for (let index = 0; index < state.gops.length; index++) {
    if (index + 1 >= state.gops.length && !includeTail) break;
    const next = index + 1 < state.gops.length ? state.gops[index + 1].packetStart : state.packetIndex;
    slices.push({
      start: state.gops[index].packetStart * TS_PACKET,
      end: next * TS_PACKET,
      complete: index + 1 < state.gops.length,
    });
  }
  return {
    slices,
    patPmt: [state.patPacket, state.pmtPacket],
  };
}

function sliceFromChunks(chunks, start, end) {
  const out = [];
  let pos = 0;
  for (const chunk of chunks) {
    const chunkEnd = pos + chunk.length;
    if (chunkEnd > start && pos < end) {
      const from = Math.max(0, start - pos);
      const to = Math.min(chunk.length, end - pos);
      out.push(chunk.subarray(from, to));
    }
    pos = chunkEnd;
    if (pos >= end) break;
  }
  return Buffer.concat(out);
}

async function finalizeJob(session, job) {
  if (job.complete) return;
  const fullBuffer = Buffer.concat(job.chunks);
  if (!job.slices.length) {
    // Not MPEG-TS (or unparsable): treat the whole file as one slice.
    job.slices = [{ start: 0, end: fullBuffer.length, complete: true }];
    job.patPmt = [];
  }
  job.patPmt = (job.patPmt || []).map((packet) => Buffer.from(packet));
  job.complete = true;
  await ensureSessionDir(session);
  const hash = createHash('sha1').update(job.url).digest('hex').slice(0, 16);
  const file = path.join(session.dir, hash + '.ts');
  await fs.writeFile(file, fullBuffer);
  await fs.writeFile(file + '.json', JSON.stringify({
    slices: job.slices.map((slice) => ({ start: slice.start, end: slice.end })),
    patPmt: job.patPmt.map((packet) => packet.toString('base64')),
  }));
  job.file = file;
  job.chunks = null;
  job.tsParser = null;
  job.patPmtBase64 = job.patPmt.map((packet) => packet.toString('base64'));
  job.patPmt = null;
  const bytes = job.slices[job.slices.length - 1].end;
  session.disk.set(job.key, { file, bytes, lastUsed: Date.now() });
  session.diskBytes += bytes;
  await evictIfNeeded(session, job.key);
  notifyJob(job);
}

function appendPending(job, pending, includeTail = false) {
  if (!pending.length) {
    if (includeTail && job.tsParser) {
      const parsed = feedTsParser(job.tsParser, Buffer.alloc(0), true);
      if (parsed) {
        job.slices = parsed.slices;
        job.patPmt = parsed.patPmt;
      }
      notifyJob(job);
    }
    return;
  }
  const merged = Buffer.concat(pending);
  job.chunks.push(merged);
  job.received += merged.length;
  pending.length = 0;
  const parsed = feedTsParser(job.tsParser, merged, includeTail);
  if (parsed) {
    job.slices = parsed.slices;
    job.patPmt = parsed.patPmt;
  }
  notifyJob(job);
}

function parseProgress() {
  // Handled incrementally inside appendPending.
}

async function pumpJob(session, job) {
  let attempts = 0;
  let pending = [];
  let pendingBytes = 0;
  try {
    while (!job.evicted) {
      const start = job.received;
      if (job.total !== null && start >= job.total) break;
      const headers = start > 0 ? { Range: `bytes=${start}-` } : {};

      let result;
      try {
        result = await fetchUpstreamStream(job.url, { timeout: 60000, headers });
      } catch (error) {
        if (noteUpstreamError(error)) throw error;
        attempts += 1;
        if (attempts > 4 || job.evicted) throw error;
        await sleep(400 * attempts);
        continue;
      }
      if (job.evicted) return;

      const status = result.status;
      const contentRange = typeof result.headers?.get === 'function' ? result.headers.get('content-range') : null;
      const contentLength = typeof result.headers?.get === 'function' ? result.headers.get('content-length') : null;
      let total = null;
      if (contentRange) {
        const match = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange);
        if (match) total = Number.parseInt(match[1], 10);
      } else if (contentLength && /^\d+$/.test(contentLength)) {
        total = Number.parseInt(contentLength, 10);
      }
      if (total !== null && job.total === null) job.total = total;

      // If the server ignored a resume Range request and started from byte 0,
      // skip the prefix we already have.
      let discard = 0;
      if (start > 0 && status === 200 && !contentRange) discard = start;

      pending = [];
      pendingBytes = 0;
      const reader = result.stream && typeof result.stream.getReader === 'function'
        ? result.stream.getReader()
        : null;

      let endedNaturally = false;
      try {
        if (reader) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              endedNaturally = true;
              break;
            }
            if (job.evicted) {
              cancelReader(reader);
              return;
            }
            let chunk = Buffer.from(value);
            if (discard > 0) {
              const skip = Math.min(discard, chunk.length);
              discard -= skip;
              chunk = chunk.subarray(skip);
              if (!chunk.length) continue;
            }
            if (job.total !== null) {
              const remaining = job.total - job.received - pendingBytes;
              if (remaining <= 0) {
                cancelReader(reader);
                break;
              }
              if (chunk.length > remaining) chunk = chunk.subarray(0, remaining);
            }
            pending.push(chunk);
            pendingBytes += chunk.length;
            if (pendingBytes >= PARSE_STEP_BYTES) {
              appendPending(job, pending);
              pendingBytes = 0;
              parseProgress(job);
            }
            if (job.total !== null && job.received + pendingBytes >= job.total) {
              cancelReader(reader);
              break;
            }
          }
          try { reader.releaseLock?.(); } catch { /* ignore */ }
        } else {
          // Buffered response fallback (no streaming support).
          let chunk = Buffer.isBuffer(result.buffer) ? result.buffer : Buffer.from(result.buffer || []);
          if (discard > 0) chunk = chunk.subarray(Math.min(discard, chunk.length));
          pending.push(chunk);
          pendingBytes += chunk.length;
          endedNaturally = true;
        }
      } catch (error) {
        // Keep whatever arrived before the connection dropped and resume below.
        appendPending(job, pending);
        pendingBytes = 0;
        parseProgress(job);
        if (job.evicted) return;
        if (job.total !== null && job.received >= job.total) break;
        attempts += 1;
        if (attempts > 4) throw error;
        await sleep(400 * attempts);
        continue;
      } finally {
        cancelReader(reader);
      }

      appendPending(job, pending);
      pendingBytes = 0;
      parseProgress(job);

      if (job.total !== null && job.received >= job.total) break;
      if (endedNaturally && job.total === null) break;
      if (job.received > start) {
        attempts = 0;
        continue; // Stream ended early; request the rest.
      }
      attempts += 1;
      if (attempts > 4) throw new Error('Upstream stream ended without data');
      await sleep(400 * attempts);
    }

    if (job.evicted) return;
    appendPending(job, pending, true);
    await finalizeJob(session, job);
    notifyJob(job);
  } catch (error) {
    throw error;
  }
}

function ensureJob(session, variant, segIndex) {
  const key = jobKey(variant, segIndex);
  let job = session.jobs.get(key);
  if (job && !job.evicted) {
    job.lastUsed = Date.now();
    return job;
  }
  job = makeJob(session, variant, segIndex);
  return job;
}

function schedulePrefetch(session, variant, startSeg) {
  if (!variant.prefetchRunning) variant.prefetchRunning = false;
  variant.wantedFrom = startSeg;
  if (variant.prefetchRunning) return;
  variant.prefetchRunning = true;
  (async () => {
    try {
      while (sessions.has(session.id)) {
        if (session.urgent > 0 || session.activeJobs > 0) {
          await sleep(150);
          continue;
        }
        const from = Math.max(0, variant.wantedFrom ?? 0);
        const limit = Math.min(variant.playlist.segments.length - 1, from + PREFETCH_AHEAD);
        let next = -1;
        for (let i = from; i <= limit; i++) {
          if (!session.jobs.has(jobKey(variant, i))) {
            next = i;
            break;
          }
        }
        if (next === -1) break;
        const job = ensureJob(session, variant, next);
        await job.done;
      }
    } finally {
      variant.prefetchRunning = false;
    }
  })();
}

async function readSliceFromJob(job, gopIndex) {
  if (!job.complete) {
    await waitForJob(job, (current) => current.complete || current.slices.length > gopIndex);
    if (!job.complete) {
      // Serve directly from the in-memory chunks once the GOP is complete.
      const slice = job.slices[gopIndex];
      return Buffer.concat([...job.patPmt, sliceFromChunks(job.chunks, slice.start, slice.end)]);
    }
  }
  const slice = job.slices[Math.min(gopIndex, job.slices.length - 1)];
  if (!slice) return Buffer.alloc(0);
  const patPmt = (job.patPmtBase64 || []).map((b64) => Buffer.from(b64, 'base64'));
  const handle = await fs.open(job.file, 'r');
  try {
    const length = slice.end - slice.start;
    const chunk = Buffer.allocUnsafe(length);
    await handle.read(chunk, 0, length, slice.start);
    return Buffer.concat([...patPmt, chunk]);
  } finally {
    await handle.close();
  }
}

// ---------------------------------------------------------------- response builders

function buildSplitPlaylist(session, variant) {
  const { segments } = variant.playlist;
  let maxSub = 0;
  const body = [];
  for (let segIndex = 0; segIndex < segments.length; segIndex++) {
    const segment = segments[segIndex];
    const count = plannedGopCount(segment.duration);
    const subDuration = segment.duration / count;
    maxSub = Math.max(maxSub, subDuration);
    for (let gop = 0; gop < count; gop++) {
      body.push(`#EXTINF:${subDuration.toFixed(6)},`);
      body.push(`/hls/${session.id}/g/${variant.index}/${segIndex}/${gop}.ts`);
    }
  }
  const head = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(maxSub))}`,
    `#EXT-X-MEDIA-SEQUENCE:${variant.playlist.mediaSequence}`,
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];
  return [...head, ...body, '#EXT-X-ENDLIST'].join('\n') + '\n';
}

function buildPassThroughPlaylist(variant, originalText) {
  const lines = originalText.split(/\r?\n/);
  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const resolved = resolveUri(trimmed, variant.url);
    return resolved || trimmed;
  });
  return out.join('\n');
}

function sendText(res, status, text, contentType = 'application/vnd.apple.mpegurl') {
  const payload = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  });
  res.end(payload);
}

function sendBuffer(res, status, buffer, contentType = 'video/mp2t') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': buffer.length,
    'Cache-Control': 'public, max-age=3600',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  });
  res.end(buffer);
}

// ---------------------------------------------------------------- request handler

async function handleMediaPlaylist(session, variant) {
  if (variant.playlist) return;
  const { text, finalUrl } = await loadPlaylist(session, variant.url);
  const parsed = parseMediaPlaylist(text, finalUrl);
  if (!parsed.segments.length) throw new Error('Upstream playlist has no segments');
  variant.originalText = text;
  variant.playlist = parsed;
  variant.split = parsed.segments.some(shouldSplitSegment) && !parsed.hasMapOrKey;
}

function prepareVariant(session, variant) {
  if (variant.split && !variant.prefetchStarted) {
    variant.prefetchStarted = true;
    schedulePrefetch(session, variant, 0);
  }
}

function createVariant(session, index, url) {
  return {
    index,
    url,
    playlist: null,
    originalText: '',
    split: false,
    prefetchStarted: false,
    prefetchRunning: false,
    wantedFrom: 0,
  };
}

async function loadVariants(session) {
  const { text, finalUrl } = await loadPlaylist(session, session.originalUrl);
  const masterVariants = parseMasterVariants(text, finalUrl);
  if (masterVariants && masterVariants.length) {
    session.variants = masterVariants.map((url, index) => createVariant(session, index, url));
    session.isMaster = true;
    return;
  }
  const variant = createVariant(session, 0, finalUrl);
  session.variants = [variant];
  session.isMaster = false;
  const parsed = parseMediaPlaylist(text, finalUrl);
  if (!parsed.segments.length) throw new Error('Upstream playlist has no segments');
  variant.originalText = text;
  variant.playlist = parsed;
  variant.split = parsed.segments.some(shouldSplitSegment) && !parsed.hasMapOrKey;
}

export async function handleHlsRequest(req, res, pathname) {
  const match = /^\/hls\/([a-f0-9]{24})\/(index\.m3u8|v\/(\d+)\.m3u8|g\/(\d+)\/(\d+)\/(\d+)\.ts)$/.exec(pathname);
  if (!match) return false;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    });
    res.end();
    return true;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 405, 'Method not allowed', 'text/plain; charset=utf-8');
    return true;
  }
  const [, sessionId, resource, variantIndexRaw, gopVariantRaw, segRaw, gopRaw] = match;
  const session = sessions.get(sessionId);
  if (!session) {
    sendText(res, 404, 'Stream session expired. Reopen the stream in Stremio.', 'text/plain; charset=utf-8');
    return true;
  }
  session.lastAccess = Date.now();

  try {
    if (resource === 'index.m3u8') {
      if (session.variantsPromise) await session.variantsPromise;
      if (!session.variants.length) await loadVariants(session);
      if (session.isMaster) {
        const lines = ['#EXTM3U', '#EXT-X-VERSION:3'];
        for (const variant of session.variants) {
          lines.push('#EXT-X-STREAM-INF:BANDWIDTH=2500000');
          lines.push(`/hls/${session.id}/v/${variant.index}.m3u8`);
        }
        sendText(res, 200, lines.join('\n') + '\n');
        return true;
      }
      const variant = session.variants[0];
      prepareVariant(session, variant);
      sendText(res, 200, variant.split
        ? buildSplitPlaylist(session, variant)
        : buildPassThroughPlaylist(variant, variant.originalText));
      return true;
    }

    if (resource.startsWith('v/')) {
      const index = Number.parseInt(variantIndexRaw, 10);
      if (!session.variants.length) await loadVariants(session);
      const variant = session.variants[index];
      if (!variant) {
        sendText(res, 404, 'Unknown variant', 'text/plain; charset=utf-8');
        return true;
      }
      await handleMediaPlaylist(session, variant);
      prepareVariant(session, variant);
      sendText(res, 200, variant.split
        ? buildSplitPlaylist(session, variant)
        : buildPassThroughPlaylist(variant, variant.originalText));
      return true;
    }

    // Sub-segment: /hls/<id>/g/<variant>/<seg>/<gop>.ts
    if (!session.variants.length) await loadVariants(session);
    const variant = session.variants[Number.parseInt(gopVariantRaw, 10)];
    if (!variant) {
      sendText(res, 404, 'Unknown variant', 'text/plain; charset=utf-8');
      return true;
    }
    await handleMediaPlaylist(session, variant);
    const segIndex = Number.parseInt(segRaw, 10);
    const gopIndex = Number.parseInt(gopRaw, 10);
    if (!variant.playlist || !variant.playlist.segments[segIndex]) {
      sendText(res, 404, 'Unknown segment', 'text/plain; charset=utf-8');
      return true;
    }
    variant.wantedFrom = segIndex;
    const job = ensureJob(session, variant, segIndex);
    let buffer;
    session.urgent += 1;
    try {
      buffer = await readSliceFromJob(job, gopIndex);
    } finally {
      session.urgent = Math.max(0, session.urgent - 1);
      job.lastUsed = Date.now();
      schedulePrefetch(session, variant, segIndex);
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Content-Type': 'video/mp2t',
        'Content-Length': buffer.length,
        'Access-Control-Allow-Origin': '*',
      });
      res.end();
    } else {
      sendBuffer(res, 200, buffer);
    }
    return true;
  } catch (error) {
    console.warn('[dragontoons] hls proxy failed:', error.message);
    sendText(res, 502, 'Stream temporarily unavailable', 'text/plain; charset=utf-8');
    return true;
  }
}

export const _test = {
  parseMasterVariants,
  parseMediaPlaylist,
  parseTsGops,
  plannedGopCount,
  shouldSplitSegment,
};

export function resetHlsProxyForTests() {
  for (const id of [...sessions.keys()]) dropSession(id);
}
