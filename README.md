# Uncutmaza — CloudStream Extension

Single-provider CloudStream 3 extension for **Uncutmaza** (`https://uncutmaza.cc`, package `com.uncutmaza`).

- Repository: `https://github.com/Kusokohei/Uncutmaza`
- Add-repository URL (paste this in CloudStream → Settings → Extensions → Add repository):
  `https://raw.githubusercontent.com/Kusokohei/Uncutmaza/main/repo.json`
- Plugin list inside `repo.json` (not the add-repository URL):
  `https://raw.githubusercontent.com/Kusokohei/Uncutmaza/builds/plugins.json`
- Extension version: `3` · status: `1` (Ok) · type: `NSFW` (adult, marked with `tvTypes = listOf("NSFW")` and `supportedTypes = setOf(TvType.NSFW)`)

## Install

1. Builds are published automatically by GitHub Actions to the `builds` branch as `Uncutmaza.cs3` + `plugins.json`.
2. In CloudStream: **Settings → Extensions → Add repository** and enter the **repo.json** link:
   `https://raw.githubusercontent.com/Kusokohei/Uncutmaza/main/repo.json`
   The same file is also published at `https://raw.githubusercontent.com/Kusokohei/Uncutmaza/builds/repo.json`.
   Do **not** enter the `plugins.json` link or the `github.com` page URL here — CloudStream needs the `repo.json` manifest and shows "Repository not found" for anything else.
3. Enable adult content: **Settings → Providers → NSFW** (or tick NSFW under content types on the home screen). CloudStream hides NSFW extensions from the repository list until this is on.
4. Install **Uncutmaza** from the list. If an older version was installed, install the update to version 3.

## What the extension does

| Method | Behaviour |
| --- | --- |
| `getMainPage` | Home `Latest Videos` (`/`) plus six tag/category sections (2026 Hindi Sex Video, Hindi Hot Web Series, Porn Web Series, Hindi Uncut Films, Ullu Originals Web Series, Niks Indian Porn). Pagination via `/page/N`. |
| `search` | WordPress search form: `GET /?s=<query>`. |
| `load` | Single video entry (`TvType.NSFW`) per detail page: title from `h1.entry-title`, poster from `og:image`, plot from `meta[name=description]`, year from `itemprop=uploadDate`, duration from `itemprop=duration`, tags from `.tags-list a.label`, related videos from `.under-video-block article.loop-video` as recommendations (not episodes). |
| `loadLinks` | Direct streams from `meta[itemprop=contentUrl]` and the FluidPlayer `<iframe srcdoc>` `<video><source>`, sent with the captured `Referer: https://uncutmaza.cc/`, `Origin` and `Accept: */*` headers. Any other known embeds go through CloudStream's built-in `loadExtractor`; unknown embeds are fetched and scanned for direct video URLs. Ad/placeholder hosts (`cdn.fluidplayer.com`, `magsrv.com`, Cloudflare, …) are ignored. |

All site requests go through CloudStream's built-in `CloudflareKiller` interceptor because the site is behind Cloudflare. Direct CDN streams (`cdn2.ixifile.xyz`) needed no cookie in the captured traffic — only the `Referer` header.

## Verification status

- **Verified against captured site responses** (the original 9.5 MB network log is not committed): every selector, endpoint and field above, using stripped copies of the captured pages as fixtures in `Uncutmaza/src/test/resources/fixtures/`.
- **Local tests:** 12 tests pass — 8 parser tests (`UncutmazaParserTest`) and 4 end-to-end provider tests (`UncutmazaProviderTest`) that run the real provider against a local HTTP server serving the captured pages, covering `getMainPage`, `search`, `load` and `loadLinks` (including the emitted stream URL and headers).
- **Build:** `./gradlew make makePluginsJson` produces `Uncutmaza/build/Uncutmaza.cs3` (`manifest.json` + `classes.dex`) and `build/plugins.json`.
- **Not verified from the build environment:** the live site answers automated requests with `HTTP 403` + `Cf-Mitigated: challenge` (Cloudflare), so live browsing and on-device playback were not exercised. If Cloudflare blocks the in-app WebView, the provider will return no results rather than crash.

## Differences from the original generated module

- Marked as adult (`NSFW`) instead of `Movie`, and only home sections that actually exist on the site are used (no `/tags`, `/actors` or detail-page sections).
- Listing cards are restricted to `.videos-list article.loop-video` so the 30 duplicated carousel `.bx-clone` cards are not shown.
- Detail pages are always one video (even titles containing "Web Series"); related cards are recommendations instead of being misread as episodes.
- Streams carry the required `Referer`/`Origin` headers and ignore ad videos (`cdn.fluidplayer.com/static/blank.mp4`) and Cloudflare challenge iframes.
- Requests go through `CloudflareKiller`; known embed hosts use `loadExtractor` with a direct-scan fallback.

## Project layout

- `build.gradle.kts` — shared Android/Kotlin/CloudStream configuration (JDK 17 toolchain, `compileSdk 35`, `minSdk 21`).
- `Uncutmaza/build.gradle.kts` — plugin metadata (version, authors, status, TV types, icon).
- `Uncutmaza/src/main/kotlin/com/uncutmaza/UncutmazaPlugin.kt` — `@CloudstreamPlugin` entry point.
- `Uncutmaza/src/main/kotlin/com/uncutmaza/UncutmazaProvider.kt` — `MainAPI` implementation.
- `Uncutmaza/src/main/kotlin/com/uncutmaza/UncutmazaParser.kt` — pure Jsoup parser and URL/duration helpers.
- `Uncutmaza/src/test/kotlin/com/uncutmaza/` — parser and provider tests.
- `Uncutmaza/src/test/resources/fixtures/` — captured pages (home, tag/search, two detail pages, not-found).
- `Uncutmaza/CAPTURE_NOTES.md` — evidence for each selector and endpoint.

## Build locally

```bash
./gradlew :Uncutmaza:testDebugUnitTest
./gradlew make makePluginsJson
```

Requires JDK 17 and the Android SDK (`ANDROID_HOME` or `local.properties`). Pushing to `main` runs the same steps in `.github/workflows/build.yml` and publishes the artifacts to the `builds` branch.
