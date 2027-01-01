package com.dragontoons

import android.util.Base64
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.app
import com.lagradost.cloudstream3.newSubtitleFile
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.Qualities
import com.lagradost.cloudstream3.utils.getAndUnpack
import com.lagradost.cloudstream3.utils.loadExtractor
import com.lagradost.cloudstream3.utils.newExtractorLink
import kotlinx.coroutines.CancellationException
import java.net.URI
import java.net.URLDecoder

/**
 * Turns the address of a player page (or of a video) into links CloudStream can play:
 * known hosts go to CloudStream's own extractors, any other page is searched for its streams,
 * subtitles and inner players.
 */
object DragontoonsPlayer {
    private const val SEND_ORIGIN = false

    private val MEDIA = Regex("(?i)\\.(m3u8|mpd|mp4|mkv|webm)(?![a-z0-9])")
    private val NOT_MEDIA = Regex("(?i)\\.(jpe?g|png|webp|gif|svg|css|js|vtt|srt|html?|php|json|ts|zip)$")
    private val SKIP = Regex("(?i)//([^/]*\\.)?(youtube(-nocookie)?\\.com|youtu\\.be|facebook\\.com|twitter\\.com|x\\.com|t\\.me|google\\.[a-z.]+|doubleclick\\.net|googlesyndication\\.com|disqus\\.com)(/|$)")

    fun origin(url: String): String = Regex("^(https?://[^/?#]+)").find(url)?.value ?: url

    fun isMedia(url: String): Boolean {
        val path = url.substringBefore('#').substringBefore('?')
        return url.startsWith("http") && !NOT_MEDIA.containsMatchIn(path) && MEDIA.containsMatchIn(url.substringBefore('#'))
    }

    /** "Movie.720p.mp4", "/1080/index.m3u8", "HD 720" -> the quality; digits inside an id do not count. */
    fun qualityOf(vararg texts: String?): Int {
        for (t in texts) {
            if (t.isNullOrBlank()) continue
            Regex("(?i)(?<![a-z0-9])(2160|1440|1080|720|576|540|480|360|240|144)(?=p|[^a-z0-9]|$)").find(t)?.let { return it.groupValues[1].toInt() }
            if (Regex("(?i)(?<![a-z0-9])(4k|uhd)(?![a-z0-9])").containsMatchIn(t)) return Qualities.P2160.value
        }
        return Qualities.Unknown.value
    }

    suspend fun emit(url: String, source: String, page: String, label: String?, callback: (ExtractorLink) -> Unit, known: ExtractorLinkType? = null) {
        val lower = url.lowercase()
        val type = known ?: when {
            lower.contains(".m3u8") -> ExtractorLinkType.M3U8
            lower.contains(".mpd") -> ExtractorLinkType.DASH
            MEDIA.containsMatchIn(lower) -> ExtractorLinkType.VIDEO
            else -> ExtractorLinkType.M3U8
        }
        val from = page
        val title = label?.trim()?.takeIf { it.isNotEmpty() && it.length < 40 && !it.equals("auto", true) }
        callback(
            newExtractorLink(source, if (title == null) source else source + " " + title, url, type) {
                this.referer = from
                this.quality = qualityOf(label, url)
                if (SEND_ORIGIN) this.headers = mapOf("Origin" to origin(from))
            }
        )
    }

    /** The address behind a button: plain, without "https:", as an iframe tag, or base64 encoded. */
    fun decode(raw: String?, base: String): String? {
        var s = raw?.trim()?.replace("\\/", "/")?.replace("&amp;", "&") ?: return null
        if (s.length < 4) return null
        if (!s.contains('/') && !s.contains('<') && s.length >= 16 && s.matches(Regex("[A-Za-z0-9+_=-]+"))) s = unbase64(s) ?: return null
        else if (!s.startsWith("http") && !s.startsWith("/") && !s.contains('<') && s.length >= 16 && s.matches(Regex("[A-Za-z0-9+/_=-]+"))) unbase64(s)?.let { s = it }
        if (s.contains("<iframe", true)) s = Regex("(?i)<iframe[^>]+?src\\s*=\\s*[\"']([^\"']+)").find(s)?.groupValues?.get(1) ?: return null
        if (s.startsWith("%") || s.startsWith("http%3A", true)) s = try { URLDecoder.decode(s, "UTF-8") } catch (_: Exception) { return null }
        if (s.startsWith("javascript", true) || s.startsWith("#") || s.startsWith("about:")) return null
        return absolute(s, base)
    }

    private fun unbase64(s: String): String? = try {
        String(Base64.decode(s.replace('-', '+').replace('_', '/'), Base64.DEFAULT), Charsets.UTF_8).trim()
            .takeIf { it.startsWith("http") || it.startsWith("//") || it.contains("<iframe", true) }
    } catch (_: Exception) { null }

    fun absolute(url: String, base: String): String? = when {
        url.startsWith("http://") || url.startsWith("https://") -> url
        url.startsWith("//") -> base.substringBefore("//").ifEmpty { "https:" } + url
        else -> try { URI(base.replace(" ", "%20")).resolve(url.replace(" ", "%20")).toString() } catch (_: Exception) { null }
    }?.takeIf { it.startsWith("http") }

    /** Returns true when at least one link was found behind [raw]. */
    suspend fun open(
        raw: String?,
        source: String,
        referer: String,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
        label: String? = null,
        depth: Int = 0
    ): Boolean {
        val url = decode(raw, referer) ?: return false
        if (SKIP.containsMatchIn(url)) return false
        // player.html?file=https://cdn/video.m3u8 - the stream is in the address itself
        val query = url.substringAfter('?', "")
        if (query.isNotEmpty() && !MEDIA.containsMatchIn(url.substringBefore('?')) && Regex("(?i)(\\.html?|\\.php|/player|/embed|/iframe)").containsMatchIn(url.substringBefore('?'))) {
            for (p in query.split('&')) {
                val v = try { URLDecoder.decode(p.substringAfter('=', ""), "UTF-8") } catch (_: Exception) { continue }
                if (v.startsWith("http") && isMedia(v)) { emit(v, source, url, label, callback); return true }
            }
        }
        if (isMedia(url)) { emit(url, source, referer, label, callback); return true }
        var found = false
        val counting: (ExtractorLink) -> Unit = { found = true; callback(it) }
        try { loadExtractor(url, referer, subtitleCallback, counting) } catch (e: CancellationException) { throw e } catch (_: Throwable) { }
        if (found) return true
        val text = try {
            val res = app.get(url, referer = referer, timeout = 20L)
            // Links without a telling name: the answer itself shows what it is
            val type = res.headers["Content-Type"].orEmpty().lowercase()
            if (type.startsWith("video/") && !type.contains("mpegurl")) { res.okhttpResponse.close(); emit(url, source, referer, label, callback, ExtractorLinkType.VIDEO); return true }
            res.text
        } catch (e: CancellationException) { throw e } catch (_: Throwable) { return false }
        if (text.trimStart().startsWith("#EXTM3U")) { emit(url, source, referer, label, callback, ExtractorLinkType.M3U8); return true }
        return scan(text, url, source, subtitleCallback, callback, label, depth)
    }

    private val STREAM_URL = Regex("(?i)(?:https?:)?//[^\\s\"'<>\\\\|,;()]+?\\.(?:m3u8|mpd|mp4|mkv|webm)(?:[?/][^\\s\"'<>\\\\]*)?")
    private val RELATIVE_URL = Regex("(?i)(?:file|src|source|url|hls|stream)[\"']?\\s*[:=]\\s*[\"'](/[^/\"'\\s][^\"'\\s]*\\.(?:m3u8|mpd|mp4)[^\"'\\s]*)[\"']")
    private val NAMED_URL = Regex("(?i)[\"']?(?:file|hls|stream|source|video|playlist|manifest)(?:_?url)?[\"']?\\s*[:=]\\s*[\"']((?:https?:)?/[^\"'\\s<>]{4,400})[\"']")
    private val SUBTITLE_URL = Regex("(?i)[\"']((?:https?:)?/[^\"'\\s]+\\.(?:vtt|srt|ass)(?:\\?[^\"'\\s]*)?)[\"']")

    /** Finds streams, subtitles and inner players in a page, a script or a JSON answer. */
    suspend fun scan(
        html: String,
        page: String,
        source: String,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
        label: String? = null,
        depth: Int = 0
    ): Boolean {
        val sb = StringBuilder(html)
        if (html.contains("eval(function(p,a,c,k")) try { sb.append('\n').append(getAndUnpack(html)) } catch (_: Throwable) { }
        Regex("atob\\(\\s*[\"']([A-Za-z0-9+/=]{16,})[\"']").findAll(html).take(20).forEach { m ->
            try { sb.append('\n').append(String(Base64.decode(m.groupValues[1], Base64.DEFAULT), Charsets.UTF_8)) } catch (_: Exception) { }
        }
        val text = sb.toString().replace("\\/", "/").replace("\\u002F", "/").replace("\\u0026", "&").replace("&amp;", "&")

        SUBTITLE_URL.findAll(text).distinctBy { it.groupValues[1] }.take(40).forEach { m ->
            if (Regex("(?i)(thumb|sprite|preview|storyboard)").containsMatchIn(m.groupValues[1])) return@forEach
            val sub = absolute(m.groupValues[1], page) ?: return@forEach
            val around = text.substring(maxOf(0, m.range.first - 120), minOf(text.length, m.range.last + 160))
            val before = around.substring(0, minOf(around.length, m.range.first - maxOf(0, m.range.first - 120)))
            val after = around.substring(minOf(around.length, before.length + m.value.length)).substringBefore('}')
            val name = LABEL.find(after)?.groupValues?.get(1) ?: LABEL.findAll(before.substringAfterLast('{')).lastOrNull()?.groupValues?.get(1)
            subtitleCallback(newSubtitleFile(name ?: "Subtitle", sub))
        }

        val links = LinkedHashMap<String, String?>()
        STREAM_URL.findAll(text).forEach { m ->
            val link = absolute(m.value, page) ?: return@forEach
            if (!isMedia(link) || Regex("(?i)(trailer|preview|sprite|thumb)").containsMatchIn(link.substringAfterLast('/'))) return@forEach
            val after = text.substring(m.range.last + 1, minOf(text.length, m.range.last + 100)).substringBefore('}').substringBefore('>')
            if (link !in links) links[link] = LABEL.find(after)?.groupValues?.get(1) ?: Regex("(?i)(?:res|size|title)\\s*=\\s*[\"']?(\\d{3,4}p?)").find(after)?.groupValues?.get(1)
        }
        RELATIVE_URL.findAll(text).forEach { m -> absolute(m.groupValues[1], page)?.let { if (it !in links) links[it] = null } }
        links.entries.take(30).forEach { (link, l) -> emit(link, source, page, l ?: label, callback) }
        if (links.isNotEmpty()) return true

        if (depth >= 2 && depth != 9) return false
        var found = false
        // "file": "/stream/123" - an address without a file ending; opening it shows whether it is a video
        NAMED_URL.findAll(text).map { it.groupValues[1] }.filter { !NOT_MEDIA.containsMatchIn(it.substringBefore('?')) }.distinct().take(4).toList().forEach { u ->
            if (!found && open(u, source, page, subtitleCallback, callback, label, 2)) found = true
        }
        if (found || depth == 9) return found
        Regex("(?i)<iframe[^>]+?(?:data-(?:lazy-)?src|src)\\s*=\\s*[\"']([^\"']+)").findAll(text).map { it.groupValues[1] }.distinct().take(4).toList().forEach { inner ->
            if (open(inner, source, page, subtitleCallback, callback, label, depth + 1)) found = true
        }
        return found
    }

    private val LABEL = Regex("(?i)[\"']?(?:label|lang|language|quality|name)[\"']?\\s*[:=]\\s*[\"']([^\"']{1,40})[\"']")
}
