# Capture notes

Evidence behind every selector, endpoint and header, taken from the captured browser network log for
`https://uncutmaza.cc` (WordPress + Retrotube theme, Cloudflare in front, no JSON API — HTML only).

| What | Value | Source |
| --- | --- | --- |
| Home / listing cards | `.videos-list article.loop-video` (20 cards on page 1) | home capture |
| Carousel clones (excluded) | `.bx-clone` articles outside `.videos-list` (30 duplicates) | home capture |
| Pagination | `.pagination a[href]` containing `/page/<n>` | home capture |
| Search | `GET /?s=<query>` (WordPress search form) | search capture |
| Detail title | `h1.entry-title` | detail capture |
| Poster | `meta[property=og:image]` | detail capture |
| Plot | `meta[name=description]` | detail capture |
| Year | `meta[itemprop=uploadDate]` | detail capture |
| Duration | `meta[itemprop=duration]` e.g. `P0DT1H11M41S` → 71 min | detail capture |
| Tags | `.tags-list a.label` | detail capture |
| Related videos | `.under-video-block article.loop-video` (8 cards) | detail capture |
| Direct stream | `meta[itemprop=contentUrl]` and `<iframe srcdoc>` FluidPlayer `<video><source src=…mp4>` | detail capture |
| Not a stream | `cdn.fluidplayer.com/static/blank.mp4` (ad placeholder), `challenges.cloudflare.com` iframe | detail capture |
| Stream CDN request headers | `Referer: https://uncutmaza.cc/`, `Origin: https://uncutmaza.cc`, `Accept: */*`; no cookie needed | CDN request capture |
| 404 page | has `.error404` class / "Page not found" title, no `h1.entry-title` | not-found capture |
| Site protection | `HTTP 403` + `Cf-Mitigated: challenge` for non-browser clients | live request |

The fixtures in `src/test/resources/fixtures/` are these captured pages with `<script>` and `<style>` blocks removed
(they do not affect any of the selectors above). The raw captures are deliberately not part of the repository.
