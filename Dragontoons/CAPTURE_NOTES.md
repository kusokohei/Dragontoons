# Dragontoons — capture analysis

Site: source site (configured in DragontoonsProvider.mainUrl)
Requests captured: 599  ·  pages analysed: 5  ·  language: en
Looks like: Next.js
Types: Movie, TvSeries, Cartoon

## Detected
✓ Listing cards: a.group.block ×40 (title: h3, poster: img[src])
✓ Search: GET /search?q=doraemon — HTML (a.group.block)
✓ Home sections: Latest, Movies, TV Shows, Collections, Watchlist, Community, Leaderboard, Profile
✗ Pagination: not seen
✓ Detail page: /show/doraemon
    title=h1 · poster=? · plot=meta description · tags=?
    episodes=a.group.block[href~=(?i)(episode|[/-]ep[-/_.]?\d|/s\d+e\d+|\d+x\d+|season|folge|bolum|capitulo|-tap-)] ×2 · iframes=1
✗ Streams: 0
✗ Embeds: none
  JSON APIs: 2
    GET https://raqjhhgnbyzmwksimyrp.supabase.co/rest/v1/comments?select=id%2Cuser_name%2Cbody%2Ccreated_at%2Cuser_bad
    GET https://raqjhhgnbyzmwksimyrp.supabase.co/rest/v1/rating_stats?select=avg_score%2Cvotes&target_type=eq.show&tar
  Custom headers: authorization, apikey, x-client-info
  Cookies: cf_clearance

## To improve the result
- The log also holds other sites. This extension is for the Dragontoons source site, which was browsed last; clear the logs before you capture the next site.
- No video stream (.m3u8/.mp4) was captured — press play on an episode/movie and let it start, then regenerate.
- Cloudflare protection detected: the bypass is switched on in the extension's settings (gear icon in CloudStream). Turn it off there if the site works without it.
- The files are behind pages on c.max26.plus, ajiotrk.vibconnect.in; the module opens them too.

## Using the module
Copy the `Dragontoons` folder into your extensions repo (next to the other providers) and build with `./gradlew Dragontoons:make`.
