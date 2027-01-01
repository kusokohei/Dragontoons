# Toonix — CloudStream Extension

CloudStream 3 extension for **Toonix** (`https://toonix.bond`, package `com.toonix`).

- Repository: `https://github.com/Kusokohei/Toonix`
- Add-repository URL (CloudStream → Settings → Extensions → Add repository):
  `https://raw.githubusercontent.com/Kusokohei/Toonix/main/repo.json`
- Plugin list (inside `repo.json`, not the add-repository URL):
  `https://raw.githubusercontent.com/Kusokohei/Toonix/builds/plugins.json`
- Extension version: `1` · status: `3` (Beta only) · types: Movie, TvSeries, Cartoon

## Automatic builds

Every push to `main` (or a manual workflow run) starts **Build Toonix Extension** in GitHub Actions:

1. `./gradlew make makePluginsJson` builds `Toonix/build/Toonix.cs3` and `build/plugins.json`.
2. The bot **github-actions[bot]** commits `Toonix.cs3`, `plugins.json` and `repo.json` to the `builds` branch (no force-push; history is kept).
3. The workflow also uploads the same files as the `toonix-cs3-and-plugins-json` artifact of the run.

The workflow uses the repository's built-in `GITHUB_TOKEN` (`permissions: contents: write`), so no personal token or secret needs to be configured. If `builds` is protected, allow GitHub Actions to push to it.

## Install in CloudStream

1. Wait for the **Build Toonix Extension** workflow to finish, then open
   `https://raw.githubusercontent.com/Kusokohei/Toonix/main/repo.json`
   and enter that URL in **Settings → Extensions → Add repository**.
2. Install **Toonix** from the list.
3. Open a show (for example Doraemon) → choose an episode → pick a server link (Legacy HLS, ad-hx MP4 qualities, ra HLS).

## What the extension does

| Part | Behaviour |
| --- | --- |
| Lists / search | Main page sections on toonix.bond; search uses the site's search page. |
| Show page | Episodes are read from the Next.js page data (`self.__next_f` payload): all seasons with episode names and thumbnails. "More Episodes" / "Extra" sources listed on the show page are added as separate episode sets (season numbers offset by 1000 / 2000 so they do not collide). |
| Episode streams | Parsed from the episode page's player data: `legacySrc` / `fastSrc` HLS playlists, servers under `/api/stream/` (HLS), `/api/hydrax/` (JSON with direct MP4 per quality), and `embedSrc` / external players as a fallback through CloudStream extractors. |
| Cloudflare | Requests go through CloudStream's `CloudflareKiller`; the extension settings include a Cloudflare switch. |

## Project layout

- `Toonix/` — the extension module (`com.toonix`): provider, player helpers, link processing, metadata, settings, plugin entry.
- `build.gradle.kts`, `settings.gradle.kts`, `gradle/` — shared Android/Kotlin/CloudStream build (JDK 17 toolchain, CloudStream API from `com.lagradost:cloudstream3:pre-release`).
- `.github/workflows/build.yml` — GitHub Actions build and publication to the `builds` branch via github-actions[bot].
- `repo.json` — CloudStream repository manifest.

## Status

- Kotlin compilation of the module was checked locally against the CloudStream API classes.
- The stream parsing was checked against saved episode pages from toonix.bond.
- Not yet built/played inside CloudStream on a device; the external-embed fallback (`abyssplayer`) and movie pages are untested.
