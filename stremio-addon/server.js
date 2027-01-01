import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildManifest, handleResource, installUrl, manifestUrl, parseExtras } from './src/addon.js';
import { configureHlsProxy, handleHlsRequest } from './src/hlsproxy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICON_PATH = path.join(__dirname, 'public', 'icon.png');

function publicBaseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  // Common PaaS environments expose the public HTTPS URL; use it unless PUBLIC_URL overrides it.
  const platformUrl = process.env.RENDER_EXTERNAL_URL
    || (process.env.SPACE_HOST ? 'https://' + process.env.SPACE_HOST : '')
    || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : '')
    || (process.env.FLY_APP_NAME ? 'https://' + process.env.FLY_APP_NAME + '.fly.dev' : '');
  if (platformUrl) return platformUrl.replace(/\/+$/, '');
  const forwardedProto = headerValue(req.headers['x-forwarded-proto']).split(',')[0].trim();
  const forwardedHost = headerValue(req.headers['x-forwarded-host']).split(',')[0].trim();
  const proto = forwardedProto || (process.env.NODE_ENV === 'production' ? 'https' : 'http');
  const host = forwardedHost || req.headers.host || '127.0.0.1:7000';
  return proto + '://' + host;
}

function headerValue(value) {
  return Array.isArray(value) ? value.join(',') : String(value || '');
}

function sendJson(res, status, body, cache = 'no-store') {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': cache,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
  });
  res.end(payload);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(html);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function landingPage(baseUrl) {
  const manifest = escapeHtml(manifestUrl(baseUrl));
  const install = escapeHtml(installUrl(baseUrl));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dragontoons · Stremio Add-on</title>
<style>
  :root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; color: #f4f4f5; background: radial-gradient(1000px 500px at 50% -10%, #0e7490 0%, #083344 30%, #09090b 70%); }
  main { width: min(680px, 100%); background: rgba(9, 9, 11, .78); border: 1px solid rgba(255, 255, 255, .1); border-radius: 24px; padding: clamp(24px, 5vw, 44px); box-shadow: 0 30px 80px rgba(0, 0, 0, .5); backdrop-filter: blur(12px); }
  .badge { display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px; background: rgba(34, 211, 238, .12); color: #67e8f9; font-size: 13px; font-weight: 600; }
  h1 { margin: 18px 0 10px; font-size: clamp(30px, 6vw, 44px); line-height: 1.05; letter-spacing: -.03em; }
  p { color: #a1a1aa; line-height: 1.65; margin: 0 0 18px; }
  .row { display: flex; flex-wrap: wrap; gap: 10px; margin: 22px 0; }
  a.button { display: inline-flex; align-items: center; justify-content: center; padding: 12px 18px; border-radius: 12px; background: #22d3ee; color: #083344; font-weight: 800; text-decoration: none; }
  a.button.secondary { background: rgba(255, 255, 255, .08); color: #f4f4f5; border: 1px solid rgba(255, 255, 255, .12); }
  .label { display: block; margin: 18px 0 6px; color: #e4e4e7; font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; }
  code { display: block; overflow-wrap: anywhere; padding: 12px 14px; border-radius: 12px; background: #18181b; border: 1px solid rgba(255, 255, 255, .08); color: #a5f3fc; font-size: 13px; line-height: 1.5; }
  ol { color: #a1a1aa; line-height: 1.75; padding-left: 20px; margin: 12px 0 0; }
  footer { margin-top: 24px; padding-top: 18px; border-top: 1px solid rgba(255, 255, 255, .08); color: #71717a; font-size: 12px; }
</style>
</head>
<body>
<main>
  <span class="badge">Stremio add-on · Dragontoons</span>
  <h1>Cartoons and anime, straight into Stremio.</h1>
  <p>Browse the Dragontoons catalogue, open any series or movie, and pick a playback server. HLS and MP4 streams are resolved when you press play.</p>
  <div class="row">
    <a class="button" href="${install}">Install in Stremio</a>
    <a class="button secondary" href="/manifest.json">Open manifest</a>
    <a class="button secondary" href="/health">Health check</a>
  </div>
  <span class="label">Manifest URL</span>
  <code>${manifest}</code>
  <ol>
    <li>Install the add-on with the button above, or paste the manifest URL into Stremio's add-on search.</li>
    <li>Open <strong>Discover</strong> and choose a Dragontoons catalogue.</li>
    <li>Open a title, choose an episode if needed, then press play on a stream.</li>
  </ol>
  <footer>This add-on only provides catalogue data and playback links. Content is supplied by the Dragontoons source site.</footer>
</main>
</body>
</html>`;
}

function parseResourcePath(pathname) {
  const match = /^\/(catalog|meta|stream)\/([^/]+)\/(.+)\.json$/.exec(pathname);
  if (!match) return null;
  const [, resource, type, rest] = match;
  let id;
  let extraSegment = '';
  const slash = rest.indexOf('/');
  if (slash === -1) {
    id = rest;
  } else {
    id = rest.slice(0, slash);
    extraSegment = rest.slice(slash + 1);
  }
  try {
    id = decodeURIComponent(id);
  } catch {
    return null;
  }
  return { resource, type, id, extras: parseExtras(extraSegment) };
}

export function createServer() {
  // HLS proxy uses the same upstream fetcher already configured by site.js;
  // configure again defensively in case this module is imported standalone.
  configureHlsProxy({ directory: path.join(__dirname, '.cache', 'hls') });
  return http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
      });
      res.end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'Bad request' });
      return;
    }
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const baseUrl = publicBaseUrl(req);

    try {
      if (pathname === '/') {
        sendHtml(res, 200, landingPage(baseUrl));
        return;
      }
      if (pathname === '/health') {
        sendJson(res, 200, { status: 'ok', addon: 'dragontoons', time: new Date().toISOString() });
        return;
      }
      if (pathname === '/manifest.json') {
        sendJson(res, 200, buildManifest(baseUrl), 'public, max-age=300');
        return;
      }
      if (pathname === '/icon.png') {
        const icon = await readFile(ICON_PATH);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': icon.length,
          'Cache-Control': 'public, max-age=86400',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(req.method === 'HEAD' ? undefined : icon);
        return;
      }

      if (pathname.startsWith('/hls/')) {
        const handled = await handleHlsRequest(req, res, pathname);
        if (!handled) sendJson(res, 404, { error: 'Not found' });
        return;
      }

      const parsed = parseResourcePath(pathname);
      if (!parsed) {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }
      // Query string extras are accepted as a convenience in addition to Stremio's path extras.
      for (const [key, value] of url.searchParams) {
        if (!(key in parsed.extras)) parsed.extras[key] = value;
      }
      const result = await handleResource({ ...parsed, baseUrl });
      if (result.status === 404) {
        sendJson(res, 404, { error: 'Unknown resource' });
        return;
      }
      sendJson(res, result.status || 200, result.body, result.cache);
    } catch (error) {
      console.error('[dragontoons] request failed:', error);
      sendJson(res, 500, { error: 'Internal server error' });
    }
  });
}

const isEntryPoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntryPoint) {
  const port = Number(process.env.PORT) || 7000;
  const host = process.env.HOST || '0.0.0.0';
  const server = createServer();
  server.listen(port, host, () => {
    const shownHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    const base = process.env.PUBLIC_URL || `http://${shownHost}:${port}`;
    console.log(`Dragontoons Stremio add-on listening on ${base}`);
    console.log(`Manifest: ${manifestUrl(base)}`);
    console.log(`Install:  ${installUrl(base)}`);
  });
}

export { publicBaseUrl, parseResourcePath };