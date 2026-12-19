package com.uncutmaza

import org.jsoup.Jsoup
import org.jsoup.nodes.Element
import java.net.URI

data class ListingItem(
    val title: String,
    val url: String,
    val posterUrl: String?,
    val isHd: Boolean = false
)

data class StreamSource(
    val url: String,
    val isHls: Boolean = false,
    val isDash: Boolean = false
)

data class DetailPage(
    val title: String,
    val posterUrl: String?,
    val plot: String?,
    val tags: List<String>,
    val year: Int?,
    val durationMinutes: Int?,
    val recommendations: List<ListingItem>,
    val streams: List<StreamSource>,
    val embeds: List<String>
)

/**
 * Pure HTML parsing for uncutmaza.cc (Retrotube WordPress theme).
 *
 * Selectors were verified against captured responses:
 * - listing cards: .videos-list article.loop-video.thumb-block
 * - pagination: .pagination a[href] containing /page/<n>
 * - detail title: h1.entry-title
 * - metadata: og:image, meta[name=description], itemprop=uploadDate/duration
 * - categories/tags: .tags-list a.label
 * - related videos: .under-video-block article.loop-video.thumb-block
 * - streams: meta[itemprop=contentUrl] and iframe[srcdoc] video/source tags
 */
object UncutmazaParser {
    const val DEFAULT_BASE_URL = "https://uncutmaza.cc"
    private const val MAX_TAGS = 15

    private val YEAR_REGEX = Regex("""\b(?:19|20)\d{2}\b""")
    private val ISO_DURATION_REGEX = Regex(
        """P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?""",
        RegexOption.IGNORE_CASE
    )
    private val STREAM_URL_REGEX = Regex(
        """https?://[^\s"'<>\\]+?\.(?:m3u8|mp4|webm|mkv|mpd)(?:\?[^\s"'<>\\]*)?""",
        RegexOption.IGNORE_CASE
    )
    private val BLOCKED_TITLE_REGEX = Regex(
        """<title[^>]*>\s*(?:just a moment|attention required|page not found|404\b)""",
        RegexOption.IGNORE_CASE
    )
    private val ERROR_404_REGEX = Regex("""class=["'][^"']*\berror404\b""", RegexOption.IGNORE_CASE)

    private val VIDEO_EXTENSIONS = listOf(".m3u8", ".mp4", ".webm", ".mkv", ".mpd")

    // Ad/tracker/placeholder hosts seen or commonly injected around the player.
    private val IGNORED_HOSTS = listOf(
        "cdn.fluidplayer.com",
        "magsrv.com",
        "exoclick.com",
        "juicyads.com",
        "trafficjunky.net",
        "gomatinequisheoi.com",
        "frozenpayerpregnant.com",
        "cloudflare.com",
        "google.com",
        "gstatic.com",
        "doubleclick.net",
        "googlesyndication.com",
        "adskeeper.com",
        "adsterra.com",
        "popads.net",
        "clickadu.com",
        "hilltopads.net"
    )

    fun parseListing(html: String, baseUrl: String = DEFAULT_BASE_URL): List<ListingItem> {
        if (isBlockedOrNotFound(html)) return emptyList()
        val doc = Jsoup.parse(html, baseUrl)
        return doc.select(".videos-list article.loop-video")
            .mapNotNull { it.toListingItem(baseUrl) }
            .distinctBy { it.url }
    }

    /** True when the pagination block links to /page/<currentPage + 1>. */
    fun hasNextPage(html: String, currentPage: Int, baseUrl: String = DEFAULT_BASE_URL): Boolean {
        val doc = Jsoup.parse(html, baseUrl)
        val next = currentPage + 1
        val nextPageRegex = Regex("""/page/$next/?$""")
        return doc.select(".pagination a[href]").any { anchor ->
            nextPageRegex.containsMatchIn(anchor.attr("href").trim())
        }
    }

    fun parseDetail(html: String, pageUrl: String = DEFAULT_BASE_URL): DetailPage? {
        if (isBlockedOrNotFound(html)) return null
        val doc = Jsoup.parse(html, pageUrl)

        val title = doc.selectFirst("h1.entry-title")?.text().clean()
            ?: doc.selectFirst("meta[property=og:title]")?.attr("content").clean()
            ?: return null
        if (title.contains("page not found", ignoreCase = true) || title.contains("404", ignoreCase = true)) {
            return null
        }

        val srcdocHtml = doc.select("iframe[srcdoc]")
            .map { it.attr("srcdoc") }
            .filter { it.isNotBlank() }

        val posterRaw = doc.selectFirst("meta[property=og:image]")?.attr("content").clean()
            ?: doc.selectFirst("meta[itemprop=thumbnailUrl]")?.attr("content").clean()
            ?: srcdocHtml.asSequence()
                .mapNotNull { Jsoup.parse(it).selectFirst("video[poster]")?.attr("poster").clean() }
                .firstOrNull()
        val posterUrl = resolveUrl(pageUrl, posterRaw)

        val plot = doc.selectFirst("meta[name=description]")?.attr("content").clean()
            ?: doc.selectFirst("meta[property=og:description]")?.attr("content").clean()
            ?: doc.selectFirst(".entry-content p")?.text().clean()

        val tagAnchors = doc.select(".tags-list a.label").ifEmpty { doc.select(".tags-list a") }
        val tags = tagAnchors
            .mapNotNull { it.text().clean() ?: it.attr("title").clean() }
            .distinct()
            .take(MAX_TAGS)

        val year = YEAR_REGEX.find(doc.selectFirst("meta[itemprop=uploadDate]")?.attr("content").orEmpty())
            ?.value?.toIntOrNull()
            ?: YEAR_REGEX.find(doc.selectFirst("#video-date")?.text().orEmpty())?.value?.toIntOrNull()
            ?: YEAR_REGEX.find(title)?.value?.toIntOrNull()

        val durationMinutes = parseIsoDurationMinutes(
            doc.selectFirst("meta[itemprop=duration]")?.attr("content")
        )

        val current = normalizePageUrl(pageUrl)
        val recommendations = doc.select(".under-video-block article.loop-video")
            .mapNotNull { it.toListingItem(pageUrl) }
            .filter { normalizePageUrl(it.url) != current }
            .distinctBy { it.url }

        return DetailPage(
            title = title,
            posterUrl = posterUrl,
            plot = plot,
            tags = tags,
            year = year,
            durationMinutes = durationMinutes,
            recommendations = recommendations,
            streams = parseDirectStreams(html, pageUrl),
            embeds = parseEmbeds(html, pageUrl)
        )
    }

    /** Direct video URLs from meta tags, <video>/<source>, iframe[srcdoc] and inline scripts. */
    fun parseDirectStreams(html: String, pageUrl: String = DEFAULT_BASE_URL): List<StreamSource> {
        val doc = Jsoup.parse(html, pageUrl)
        val found = LinkedHashSet<StreamSource>()

        fun add(raw: String?) {
            toStreamSource(raw, pageUrl)?.let { found.add(it) }
        }

        fun addFromMarkup(markup: String) {
            val inner = Jsoup.parse(markup, pageUrl)
            inner.select("meta[itemprop=contentUrl]").forEach { add(it.attr("content")) }
            inner.select("video[src], video source[src], source[src]").forEach { add(it.attr("src")) }
            STREAM_URL_REGEX.findAll(markup).forEach { add(it.value) }
        }

        // Primary source: WordPress/Retrotube itemprop metadata.
        doc.select("meta[itemprop=contentUrl]").forEach { add(it.attr("content")) }

        // Fallback: a plain HTML5 player directly in the page.
        doc.select("video[src], video source[src], source[src]").forEach { add(it.attr("src")) }

        // Captured player: iframe srcdoc holds the FluidPlayer HTML5 <video>.
        doc.select("iframe[srcdoc]").forEach { frame ->
            val srcdoc = frame.attr("srcdoc")
            if (srcdoc.isNotBlank()) addFromMarkup(srcdoc)
        }

        // Final fallback: inline scripts or unparsed markup containing a video URL.
        addFromMarkup(html)

        return found.toList()
    }

    /** Non-player iframes (known hosts for CloudStream extractors), excluding Cloudflare/ad frames. */
    fun parseEmbeds(html: String, pageUrl: String = DEFAULT_BASE_URL): List<String> {
        val doc = Jsoup.parse(html, pageUrl)
        return doc.select("iframe[src], iframe[data-src]")
            .mapNotNull { frame ->
                val raw = frame.attr("data-src").ifBlank { frame.attr("src") }
                val url = resolveUrl(pageUrl, raw) ?: return@mapNotNull null
                url.takeUnless { isIgnoredEmbed(url) }
            }
            .distinct()
    }

    fun toStreamSource(raw: String?, baseUrl: String): StreamSource? {
        val normalized = normalizeCandidate(raw) ?: return null
        val url = resolveUrl(baseUrl, normalized) ?: return null
        if (!isDirectVideoUrl(url) || isIgnoredStream(url)) return null
        val path = runCatching { URI(url).path }.getOrNull()?.lowercase().orEmpty()
        return StreamSource(
            url = url,
            isHls = path.endsWith(".m3u8"),
            isDash = path.endsWith(".mpd")
        )
    }

    fun isDirectVideoUrl(url: String): Boolean {
        val path = runCatching { URI(url).path }.getOrNull() ?: url.substringBefore('?')
        val lower = path.lowercase()
        return VIDEO_EXTENSIONS.any { lower.endsWith(it) }
    }

    fun isBlockedOrNotFound(html: String): Boolean {
        if (BLOCKED_TITLE_REGEX.containsMatchIn(html)) return true
        if (ERROR_404_REGEX.containsMatchIn(html)) return true
        // Short Cloudflare interstitial with no listing markers.
        if (html.length < 2000 && html.contains("cloudflare", ignoreCase = true) &&
            !html.contains("loop-video", ignoreCase = true)
        ) return true
        return false
    }

    fun resolveUrl(baseUrl: String, raw: String?): String? {
        var value = raw?.trim().orEmpty()
        if (value.isEmpty()) return null
        if (value.startsWith("data:", ignoreCase = true) ||
            value.startsWith("javascript:", ignoreCase = true) ||
            value == "#"
        ) return null

        value = value.replace("\\/", "/")
        value = value.replace(" ", "%20")
        return try {
            val base = URI(baseUrl)
            val resolved = base.resolve(value).toString()
            if (resolved.startsWith("http://") || resolved.startsWith("https://")) resolved else null
        } catch (_: Exception) {
            null
        }
    }

    fun parseIsoDurationMinutes(iso: String?): Int? {
        val value = iso?.trim().orEmpty()
        if (value.isEmpty()) return null
        val match = ISO_DURATION_REGEX.matchEntire(value) ?: return null
        val days = match.groupValues[1].toLongOrNull() ?: 0L
        val hours = match.groupValues[2].toLongOrNull() ?: 0L
        val minutes = match.groupValues[3].toLongOrNull() ?: 0L
        val seconds = match.groupValues[4].toLongOrNull() ?: 0L
        val totalMinutes = (days * 24 * 60) + (hours * 60) + minutes + (seconds / 60)
        return totalMinutes.toInt().takeIf { it > 0 }
    }

    private fun Element.toListingItem(baseUrl: String): ListingItem? {
        val anchor = selectFirst("a[href]") ?: return null
        val href = resolveUrl(baseUrl, anchor.attr("href")) ?: return null
        val title = anchor.attr("title").clean()
            ?: selectFirst("header.entry-header span")?.text().clean()
            ?: selectFirst("header.entry-header")?.text().clean()
            ?: selectFirst("img[alt]")?.attr("alt").clean()
            ?: return null

        val img = selectFirst("img")
        val posterRaw = listOfNotNull(
            img?.attr("data-lazy-src"),
            img?.attr("data-src"),
            img?.attr("src"),
            attr("data-main-thumb")
        ).map { it.trim() }
            .firstOrNull { it.isNotEmpty() && !it.startsWith("data:", ignoreCase = true) }

        return ListingItem(
            title = title,
            url = href,
            posterUrl = resolveUrl(baseUrl, posterRaw),
            isHd = selectFirst("span.hd-video") != null
        )
    }

    private fun normalizeCandidate(raw: String?): String? {
        var value = raw?.trim().orEmpty()
        if (value.isEmpty()) return null
        value = value.replace("\\/", "/")
        value = value.substringBefore("&quot;").substringBefore("&#").trim()
        repeat(2) { value = value.replace("&amp;", "&") }
        return value.takeIf { it.isNotEmpty() }
    }

    private fun isIgnoredStream(url: String): Boolean {
        val uri = runCatching { URI(url) }.getOrNull() ?: return true
        val host = uri.host?.lowercase() ?: return true
        if (IGNORED_HOSTS.any { host == it || host.endsWith(".$it") }) return true
        val path = uri.path?.lowercase().orEmpty()
        if (path.endsWith("/blank.mp4") || path.contains("fluidplayer")) return true
        return false
    }

    private fun isIgnoredEmbed(url: String): Boolean {
        val uri = runCatching { URI(url) }.getOrNull() ?: return true
        val host = uri.host?.lowercase() ?: return true
        if (host == "cloudflare.com" || host.endsWith(".cloudflare.com")) return true
        if (IGNORED_HOSTS.any { host == it || host.endsWith(".$it") }) return true
        val path = uri.path.orEmpty().lowercase()
        if (path.contains("/cdn-cgi/")) return true
        return false
    }

    private fun normalizePageUrl(url: String): String = url.substringBefore('#').trimEnd('/')

    private fun String?.clean(): String? = this?.trim()?.takeIf { it.isNotBlank() }
}
