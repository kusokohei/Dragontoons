# Dragontoons — Stremio add-on

A small standalone Node.js add-on that brings the Dragontoons catalogue (cartoons, anime series and movies) into Stremio with **catalogues**, **metadata**, **episode lists** and **playable HLS streams**.

It is independent from the CloudStream extension in the repository root; the existing extension is untouched.

## Requirements

- **Node.js 20 or newer** (uses `wreq-js` native bindings to get past the source site's Cloudflare fingerprint check).
- Windows, macOS or Linux (x64/arm64).

## Run locally

```bash
cd stremio-addon
npm install
npm start
```

The server listens on `http://127.0.0.1:7000` by default and prints its manifest and install URLs:

- Landing page: `http://127.0.0.1:7000/`
- Manifest: `http://127.0.0.1:7000/manifest.json`
- Stremio install: `stremio://127.0.0.1:7000/manifest.json`

Open the landing page and click **Install in Stremio**, or paste the manifest URL into Stremio's add-on search (on mobile, the `stremio://` link or a hosted HTTPS URL is easiest).

If Stremio Desktop on another device or in the browser cannot reach `127.0.0.1`, set `PUBLIC_URL` to an address it can reach, for example:

```bash
PUBLIC_URL=http://192.168.1.20:7000 npm start
```

## What it provides

| Resource | Details |
| --- | --- |
| **Catalogues** | Series: **Trending**, **Cartoons**, **Anime**, **Search**. Movies: **Cartoon Movies**, **Anime Movies**, **Search**. 100 items per page. Sections follow the site's own CARTOON/ANIME category tags. |
| **Metadata** | Poster, background, plot, year, genres, plus the full episode list for series. |
| **Extra episode sources** | Shows that have "More Episodes" sources on the site (e.g. Doraemon server 2 and list C) get those episodes appended as additional Stremio seasons. |
| **Streams** | Resolved fresh at play time from the page's player payload: `legacySrc`, `fastSrc`, player servers, Hydrax quality lists and embedded players. HLS and MP4 are both supported. |
| **Fast seeking** | Legacy/fast HLS streams whose segments are huge (~40 s, 12–15 MB each) are routed through the add-on's own HLS proxy and shown as **Legacy (Fast Seek)**. The proxy splits each segment on its ~2 s keyframes, streams the segment progressively so playback/seeking starts after the first keyframe (~2 s) instead of waiting for the whole 40 s file, and prefetches the next segments. Movie `ra` streams are passed through unchanged. |

Stremio IDs: `dt_series_<slug>` and `dt_movie_<slug>`. Episode stream IDs embed the real source slug and season (`dt_series_<slug>:<source>:<season>:<episode>`), so streams always resolve to the correct page even when the Stremio season number is offset.

Search uses the site's public catalogue page (`/search`) filtered locally, because `/search?q=...` is blocked by Cloudflare.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `7000` | HTTP port. |
| `HOST` | `0.0.0.0` | Bind address. |
| `PUBLIC_URL` | derived from request | Public HTTPS/HTTP base URL used in the manifest, logo and install links. Set this when deploying behind a proxy or tunnel. |
| `DRAGONTOONS_BASE_URL` | `https://toonix.bond` | Source site base URL. |
| `DRAGONTOONS_COOKIE` | *(empty)* | Optional `Cookie` header for the source site. Keep it in the environment only; never commit it. |
| `DRAGONTOONS_HTTP_CLIENT` | `wreq` | Set to `node` to force Node's built-in `fetch` (only useful if the source stops challenging requests). |

Caching is in-memory: catalogues and metadata 15–30 minutes, season pages 30 minutes, streams 2 minutes.

The HLS seek proxy temporarily stores downloaded segments under `.cache/hls/` (created next to `server.js`). Each active stream session is capped at ~200 MB on disk (oldest segments are evicted first), up to 8 sessions are kept, and sessions idle for 45 minutes are removed automatically. You can safely delete `.cache/hls` while the server is stopped.

## Deploying (permanent URL)

A temporary Cloudflare quick tunnel (`https://<random-words>.trycloudflare.com`) works for testing, but its address is random and changes on every restart. To get a stable URL with a name you choose, deploy the add-on once to any host that runs Docker or Node 20+:

| Host | Resulting URL | Notes |
| --- | --- | --- |
| **Render** (free plan) | `https://dragontoons.onrender.com/manifest.json` | A `render.yaml` Blueprint is included at the repository root. Push to GitHub, then Render Dashboard → **New + → Blueprint** → pick the repo. Rename `name` in `render.yaml` to change the subdomain. Free instances sleep after ~15 min idle, so the first request can take ~30–60 s. |
| **Railway** | `https://<name>.up.railway.app/manifest.json` | Deploy from the GitHub repo with the `stremio-addon` Dockerfile, then set a custom domain / service name. |
| **Fly.io** | `https://dragontoons.fly.dev/manifest.json` | `fly launch` in `stremio-addon/`, app name `dragontoons`. |
| **VPS + Cloudflare Named Tunnel** | `https://dragontoons.yourdomain.com/manifest.json` | Needs a domain on Cloudflare; create a named tunnel pointing at `http://127.0.0.1:7000`. |
| **VPS / Docker** | your own domain | `docker build -t dragontoons . && docker run -p 7000:7000 -e PUBLIC_URL=https://your.domain dragontoons` |

The server automatically uses `RENDER_EXTERNAL_URL`, `RAILWAY_PUBLIC_DOMAIN` and `FLY_APP_NAME` when `PUBLIC_URL` is unset; for anything else set `PUBLIC_URL` to the public HTTPS base URL. Example:

```bash
PUBLIC_URL=https://dragontoons.example.com npm start
```

Behind Nginx/Caddy, forward `X-Forwarded-Proto` and `X-Forwarded-Host` (the server reads them when `PUBLIC_URL` is unset).

Once deployed, the manifest URL is `<your-url>/manifest.json` and the install link is `stremio://<your-url>/manifest.json`.

## Cloudflare note

The source site sits behind Cloudflare and rejects requests whose TLS/HTTP2 fingerprint does not look like a browser (Node's `fetch` and `curl` get HTTP 403). The add-on therefore uses `wreq-js`, which sends a real Chrome fingerprint, and avoids overriding the `User-Agent`/`Accept` headers it generates. If `wreq-js` cannot load on a platform, the add-on logs a warning and falls back to Node `fetch`.

This handles fingerprint-based blocks only. If the site starts serving a JavaScript/Turnstile interstitial, no TLS-level client can pass it; the add-on will report the source as blocked (`SiteBlockedError`) and return empty results.

## Tests

```bash
npm test          # offline unit + server tests (no network)
npm run test:live # live checks against the source: catalogues, search, metadata, episodes, streams
```

The live test fetches Doraemon's full episode list (it reads every season page), which typically takes 10–20 seconds depending on source response times.

## Project layout

| Path | Contents |
| --- | --- |
| `server.js` | HTTP server: landing page, `/manifest.json`, `/icon.png`, `/health`, Stremio resource routes, CORS. |
| `src/addon.js` | Manifest, extras parsing, resource dispatch and error handling. |
| `src/site.js` | Source client: browser-fingerprinted fetch, caching, catalogues, search, metadata, episodes, stream extraction. |
| `src/flight.js` | Parser for the site's Next.js flight (RSC) payload. |
| `src/hlsproxy.js` | Fast-seek HLS proxy: playlist rewriting, keyframe splitting of big MPEG-TS segments, progressive streaming and prefetch cache. |
| `scripts/smoke.js` | Live end-to-end smoke test. |
| `test/` | Offline unit and server tests. |
| `public/icon.png` | Add-on icon (copied from `../assets/icon.png`). |