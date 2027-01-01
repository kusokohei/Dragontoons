<div align="center">

<img src="assets/icon.png" alt="Dragontoons icon" width="144" height="144">

<h1 align="center">Dragontoons</h1>

<p><strong>Cartoons with multi-server playback, full season data and subtitles — built for CloudStream 3 and AnymeX.</strong></p>

<p><sub>An extension for the CloudStream 3 extension API, published automatically from this repository.</sub></p>

<a href="#compatibility"><img src="https://img.shields.io/badge/Compatibility-CloudStream%203%20%E2%80%A2%20AnymeX-22d3ee?style=for-the-badge" alt="Compatible with CloudStream 3 and AnymeX"></a>
<a href="https://raw.githubusercontent.com/Kusokohei/Dragontoons/builds/plugins.json"><img src="https://img.shields.io/badge/Extension-8-0ea5e9?style=for-the-badge" alt="Extension version 8"></a>
<a href="#status"><img src="https://img.shields.io/badge/Status-Beta-f59e0b?style=for-the-badge" alt="Beta status"></a>

<br><br>

<a href="#preview"><img src="https://img.shields.io/badge/PREVIEW-22d3ee?style=for-the-badge" alt="Preview"></a>
<a href="#install"><img src="https://img.shields.io/badge/INSTALL-0ea5e9?style=for-the-badge" alt="Install"></a>
<a href="#features"><img src="https://img.shields.io/badge/FEATURES-38bdf8?style=for-the-badge" alt="Features"></a>
<a href="#settings"><img src="https://img.shields.io/badge/SETTINGS-f59e0b?style=for-the-badge" alt="Settings"></a>
<a href="#troubleshooting"><img src="https://img.shields.io/badge/HELP-5bbfa3?style=for-the-badge" alt="Troubleshooting"></a>

</div>

> [!IMPORTANT]
> **Dragontoons is a CloudStream 3 extension.** It installs from a CloudStream repository and runs in **CloudStream 3**, **AnymeX** (through its CloudStream extension support) and compatible CloudStream 3 forks.

Dragontoons brings the Dragontoons cartoon catalogue into your streaming app: home rows for **Popular Shows, Cartoons and Cartoon Movies**, full cartoon details, seasons and episodes, multi-server playback links and subtitles.

> [!NOTE]
> Dragontoons is a client-side extension — **not a media host, scraper service or streaming service**. Media is provided by the Dragontoons source site; this repository only contains extension code and build configuration.

---

## Status

| | |
| --- | --- |
| **Extension version** | 8 |
| **Status** | Beta (status 3) |
| **Package** | `com.dragontoons` |
| **Module** | `Dragontoons/` |
| **Supported types** | Cartoon |
| **Content** | Cartoons only — no movies or TV series |
| **Language** | English |

---

## Preview

<div align="center">

<a href="assets/preview.svg"><img src="assets/preview.svg" alt="Dragontoons inside a mobile streaming app — home rows, details and player links" width="100%"></a>

<br><br>

<a href="assets/features.svg"><img src="assets/features.svg" alt="Dragontoons feature overview" width="100%"></a>

<br><br>

<strong>Dragontoons interface concept inside a CloudStream-style app</strong>

</div>

---

## Compatibility

| Host | Works with Dragontoons? | Notes |
| --- | :---: | --- |
| **CloudStream 3** | ✅ | Primary target. Full Cloudflare bypass through CloudflareKiller, all home rows, multi-server link extraction and subtitles. |
| **AnymeX** | ✅ | Uses the same CloudStream 3 package. Cloudflare challenges fall back to the public catalogue and plain requests, so home and search still populate. |
| **Other CloudStream 3 forks** | ✅ | Works if the fork supports CloudStream 3 extensions and can play HLS/MP4 streams. |

> [!TIP]
> **The extension provides the data; your app draws the UI.** Home row layout, player controls, subtitle rendering and link labels are shown by the host app and may look different between CloudStream 3 and AnymeX.

---

## Install

### 1. Add the Dragontoons repository

Copy this raw repository index URL:

```text
https://raw.githubusercontent.com/Kusokohei/Dragontoons/main/repo.json
```

**CloudStream 3**

1. Open **Settings → Extensions → Add repository**.
2. Paste the URL above and save.
3. Open the added **Dragontoons** repository and install **Dragontoons**.

**AnymeX**

1. Open **Extensions → CloudStream → Add repository**.
2. Paste the URL above and save.
3. Install **Dragontoons**, then open it. Home shows **Popular Shows**, **Cartoons** and **Cartoon Movies**, each with endless scrolling.

> [!WARNING]
> Use the **raw `repo.json` URL from the `main` branch**. Do not use a GitHub page, a `.cs3` link or a fork URL.

Updates arrive through the same repository whenever a new build is published. If you previously installed the extension under an older name, remove that entry after installing Dragontoons.

### 2. Open Dragontoons

Open any cartoon from a home row or search, pick an episode, then choose a server or quality to play.

---

## Features

| | |
| --- | --- |
| **🏠 Home rows** | Popular Shows, Cartoons and Cartoon Movies, with paged endless scrolling through both catalogues. |
| **🔎 Search with fallback** | Searches the site directly; when a Cloudflare challenge blocks search, it filters the public catalogue pages locally instead of returning empty results. |
| **🛡️ Cloudflare handling** | Solves site challenges through CloudflareKiller when available, retries with plain requests on hosts with a reduced runtime, and detects challenge pages explicitly. |
| **🎬 Rich title details** | Poster, plot, tags, year and recommendations from the title page, plus optional metadata enrichment. |
| **📺 Seasons and episodes** | Every season and episode from the site's page data, sorted by season and episode, with labels and thumbnails where available. |
| **▶️ Multi-server playback** | The site's own player servers, Hydrax quality responses (direct MP4), HLS playlists, embedded players and generic extractors, probed in parallel. |
| **🎚️ Quality labels** | Resolution is read from server labels, quality lists and stream URLs and shown on each link. |
| **💬 Subtitles** | Subtitle tracks found on the page (VTT, SRT, ASS) and English subtitles from OpenSubtitles v3 when a title is matched. |
| **🧩 Metadata enrichment** | Matches cartoon titles to IMDb (via Cinemeta) or AniList/MAL (anime), filling missing plot, genres, cast, rating, background, logo, trailer and episode details. Never overwrites data from the site. |
| **⚡ Catalogue cache** | Public catalogue pages are cached for 15 minutes so the fallback home and search stay fast on repeat visits. |
| **🧰 Built-in diagnostics** | Connection test and a debug log of requests, responses and errors — view or clear it from the settings dialog. |

---

## Settings

Open **Extensions → Dragontoons → settings (gear icon)**.

| Setting | Default | What it controls |
| --- | --- | --- |
| **Use the Cloudflare bypass (CloudflareKiller)** | On | Sends requests through the hidden web view bypass when the site shows a challenge. Turn it off if the site loads fine without it. |
| **Keep a debug log (requests, answers, errors)** | Off | Records up to 400 lines of request, response and error details for troubleshooting. |
| **Test the site connection** | — | Requests the site and reports the HTTP code and response size, or the error. |
| **View the log** | — | Opens the debug log; **Clear** empties it. |

> [!IMPORTANT]
> Tap **Save** in the settings dialog to apply changes. The debug log is kept in memory and is cleared when the app restarts.

---

## Playback and subtitles

### Links

Dragontoons resolves playable links in this order:

<p align="center">
  <code>Site player data</code> → <code>Server list</code> → <code>Hydrax qualities</code> → <code>HLS playlists</code> → <code>Embedded players</code> → <code>Extractors</code>
</p>

- **Site player data** comes from the page's embedded Next.js flight data: legacy and fast playlists plus a list of servers, each with its own versions and labels.
- **Hydrax** quality responses return a direct MP4 address for each quality, which is mapped to a separate link with its quality label.
- **Server buttons, iframes, download links and inline script data** are scanned too, until a playable stream is found.
- Up to **25 servers** are probed in parallel so one slow host does not block the others.
- Host-specific player filters and link sorting are controlled by your app.

### Subtitles

- Subtitle files referenced in the page data or player responses (VTT, SRT, ASS) are attached to the episode.
- **OpenSubtitles v3** is queried for English subtitles when a cartoon is matched to an IMDb ID; anime titles are matched through AniList and the ani.zip mappings.
- Subtitle display and track selection are handled by your player.

> [!NOTE]
> Some links depend on external extractors provided by your host app. If a server shows no playable link, try another server or quality.

---

## Troubleshooting

| Problem | Try this |
| --- | --- |
| **Home rows are empty** | Update to the latest extension version and reopen the tab. On AnymeX the extension falls back to the public catalogue when the front page is challenged. Turn on the debug log and tap **Test the site connection** to see the HTTP result. |
| **Search returns no results** | Search falls back to filtered catalogue pages when the site shows a challenge. Check the debug log for challenge or request errors and try again after a moment. |
| **No playable links** | Try another server, quality or episode. Enable the debug log and check whether the site returned player data or the request was blocked. |
| **Subtitles missing** | The title may not have a confirmed IMDb/AniList match, or the page had no subtitle track. Check the debug log and try another source. |
| **Wrong or missing metadata** | Enrichment only links titles on an exact name match, so generic names may stay unmatched. Data from the site is never overwritten. |
| **Repository does not appear** | Make sure the raw `repo.json` URL returns JSON starting with `{` and that you added it under the repository/extension settings of your app. |
| **Old name or icon after updating** | Remove the old extension entry and install **Dragontoons** again. |

For deeper diagnostics, enable **Keep a debug log**, reproduce the problem, then open **View the log**. Before sharing any log, remove private URLs and request headers.

---

## Privacy and security

- This repository does **not** contain tokens, API keys, cookies or credentials.
- Requests for catalogue data, title pages and playback links go to the Dragontoons source site.
- Metadata and subtitle lookups use public services: **Cinemeta (Stremio)**, **AniList**, **ani.zip** and **OpenSubtitles v3 (Stremio)**.
- The debug log can contain request URLs and response details. **Never share** unredacted logs, private links or account data in issues, screenshots or discussions.

---

## Development and releases

- **Extension version:** `8` - integer version used by CloudStream for updates.
- **Package:** `com.dragontoons` — plugin class `com.dragontoons.DragontoonsPlugin`.
- **Module:** `Dragontoons/`.

Every push to `main` (excluding Markdown-only changes) runs **Build Dragontoons Extension** in GitHub Actions:

1. `./gradlew make makePluginsJson` builds `Dragontoons.cs3` and `plugins.json` on JDK 17.
2. **github-actions[bot]** publishes `Dragontoons.cs3`, `plugins.json` and `repo.json` to the `builds` branch without force-pushing.
3. The same files are uploaded as the `dragontoons-cs3-and-plugins-json` workflow artifact.

The workflow uses the built-in `GITHUB_TOKEN` with `permissions: contents: write`; no personal token is required. If the `builds` branch is protected, allow GitHub Actions to push to it.

| Path | Contents |
| --- | --- |
| `Dragontoons/` | Extension module: provider, metadata enrichment, link/player resolution, settings and plugin entry |
| `stremio-addon/` | Standalone Node.js Stremio add-on (catalogues, metadata, streams) |
| `assets/` | Icon, banner, logo and README preview graphics |
| `repo.json` | CloudStream repository manifest (points to the published plugin list) |
| `.github/workflows/build.yml` | Build and publish workflow |
| `build.gradle.kts`, `settings.gradle.kts` | Gradle root build for the module |

---

## Stremio add-on

The repository also contains a standalone Stremio add-on in [`stremio-addon/`](stremio-addon/), separate from the CloudStream extension. It needs **Node.js 20+**:

```bash
cd stremio-addon
npm install
npm start
```

Then open `http://127.0.0.1:7000/` and click **Install in Stremio**, or paste `http://127.0.0.1:7000/manifest.json` into Stremio. It provides Trending, Cartoons, Anime, Cartoon Movies, Anime Movies and Search catalogues, full metadata and episode lists (including extra "More Episodes" sources), and HLS/MP4 streams resolved at play time. See [`stremio-addon/README.md`](stremio-addon/README.md) for configuration, deployment and the Cloudflare note.

---

## Credits

- **Kusokohei** — author and maintainer of Dragontoons.
- **[CloudStream 3](https://github.com/recloudstream/cloudstream)** and the **CloudStream Gradle plugin** — extension API, build tooling and package format.
- **[AnymeX](https://github.com/RyanYuuki/AnymeX)** — CloudStream extension runtime support.
- **Stremio add-on ecosystem** — Cinemeta metadata, OpenSubtitles v3 and ani.zip mappings.

<div align="center">

<a href="https://github.com/kusokohei/Dragontoons"><img src="https://img.shields.io/badge/Source-Dragontoons-22d3ee?style=for-the-badge&logo=github&logoColor=white" alt="Dragontoons on GitHub"></a>

<br><br>

<sub>Dragontoons — CloudStream 3 extension for CloudStream 3 and AnymeX.</sub>

</div>
