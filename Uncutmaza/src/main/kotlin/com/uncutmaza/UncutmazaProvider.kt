package com.uncutmaza

import com.lagradost.cloudstream3.HomePageResponse
import com.lagradost.cloudstream3.LoadResponse
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.SearchQuality
import com.lagradost.cloudstream3.SearchResponse
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.TvType
import com.lagradost.cloudstream3.app
import com.lagradost.cloudstream3.mainPageOf
import com.lagradost.cloudstream3.network.CloudflareKiller
import com.lagradost.cloudstream3.newHomePageResponse
import com.lagradost.cloudstream3.newMovieLoadResponse
import com.lagradost.cloudstream3.newMovieSearchResponse
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.getQualityFromName
import com.lagradost.cloudstream3.utils.loadExtractor
import com.lagradost.cloudstream3.utils.newExtractorLink
import kotlin.coroutines.cancellation.CancellationException
import java.net.URLEncoder

class UncutmazaProvider : MainAPI() {
    override var mainUrl = UncutmazaParser.DEFAULT_BASE_URL
    override var name = "Uncutmaza"
    override var lang = "en"
    override val hasMainPage = true
    override val hasDownloadSupport = true
    override val hasQuickSearch = false
    override val supportedTypes = setOf(TvType.Movie)

    // Keeps Cloudflare clearance cookies in memory across requests on this provider instance.
    private val cloudflare = CloudflareKiller()

    override val mainPage = mainPageOf(
        "$mainUrl/" to "Latest Videos",
        "$mainUrl/tag/2026-hindi-sex-video" to "2026 Hindi Sex Video",
        "$mainUrl/category/hindi-hot-web-series" to "Hindi Hot Web Series",
        "$mainUrl/category/porn-web-series" to "Porn Web Series",
        "$mainUrl/category/hindi-uncut-films" to "Hindi Uncut Films",
        "$mainUrl/category/ullu-originals-web-series" to "Ullu Originals Web Series",
        "$mainUrl/category/niks-indian-porn" to "Niks Indian Porn"
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val url = pagedUrl(request.data, page)
        val html = fetchPage(url)
            ?: return newHomePageResponse(request.name, emptyList(), hasNext = false)

        val items = UncutmazaParser.parseListing(html, mainUrl).map { it.toSearchResponse() }
        val hasNext = items.isNotEmpty() && UncutmazaParser.hasNextPage(html, page, mainUrl)
        return newHomePageResponse(request.name, items, hasNext = hasNext)
    }

    override suspend fun search(query: String): List<SearchResponse> {
        // Captured search form: GET https://uncutmaza.cc/?s=<query>
        val html = fetchPage("$mainUrl/?s=${query.enc()}") ?: return emptyList()
        return UncutmazaParser.parseListing(html, mainUrl).map { it.toSearchResponse() }
    }

    override suspend fun load(url: String): LoadResponse? {
        val html = fetchPage(url) ?: return null
        val detail = UncutmazaParser.parseDetail(html, url) ?: return null

        // Every detail page is a single video (even titles containing "Web Series").
        // Related-video cards on the page are recommendations, not episodes.
        return newMovieLoadResponse(detail.title, url, TvType.Movie, url) {
            this.posterUrl = detail.posterUrl
            this.plot = detail.plot
            this.tags = detail.tags
            this.year = detail.year
            this.duration = detail.durationMinutes
            this.recommendations = detail.recommendations.map { it.toSearchResponse() }
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit
    ): Boolean {
        var found = false
        val emitted = mutableSetOf<String>()

        suspend fun emit(stream: StreamSource) {
            if (!emitted.add(stream.url)) return

            val type = when {
                stream.isHls -> ExtractorLinkType.M3U8
                stream.isDash -> ExtractorLinkType.DASH
                else -> ExtractorLinkType.VIDEO
            }
            val link = newExtractorLink(
                source = name,
                name = when (type) {
                    ExtractorLinkType.M3U8 -> "$name HLS"
                    ExtractorLinkType.DASH -> "$name DASH"
                    else -> "$name MP4"
                },
                url = stream.url,
                type = type
            ) {
                // Captured CDN requests used https://uncutmaza.cc/ as Referer and sent no cookies.
                this.referer = "$mainUrl/"
                this.quality = getQualityFromName(stream.url)
                this.headers = mapOf(
                    "Referer" to "$mainUrl/",
                    "Origin" to mainUrl,
                    "Accept" to "*/*"
                )
            }
            callback(link)
            found = true
        }

        var streams: List<StreamSource> = emptyList()
        var embeds: List<String> = emptyList()

        if (UncutmazaParser.isDirectVideoUrl(data)) {
            streams = listOfNotNull(UncutmazaParser.toStreamSource(data, data))
        } else {
            val html = fetchPage(data)
            if (html != null) {
                val detail = UncutmazaParser.parseDetail(html, data)
                if (detail != null) {
                    streams = detail.streams
                    embeds = detail.embeds
                } else {
                    streams = UncutmazaParser.parseDirectStreams(html, data)
                    embeds = UncutmazaParser.parseEmbeds(html, data)
                }
            }
        }

        streams.forEach { emit(it) }

        for (embed in embeds) {
            // Known embed hosts are resolved by CloudStream's built-in extractors.
            val resolved = try {
                loadExtractor(embed, data, subtitleCallback, callback)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                false
            }
            if (resolved) {
                found = true
                continue
            }

            // Unknown embed host: fetch the embed page and scan it for direct video URLs.
            val embedHtml = fetchPage(embed, referer = data) ?: continue
            UncutmazaParser.parseDirectStreams(embedHtml, embed).forEach { emit(it) }
        }

        return found
    }

    private fun pagedUrl(base: String, page: Int): String {
        if (page <= 1) return base
        return "${base.trimEnd('/')}/page/$page"
    }

    private suspend fun fetchPage(url: String, referer: String = "$mainUrl/"): String? {
        return try {
            val headers = mapOf(
                "Referer" to referer,
                "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language" to "en-US,en;q=0.9"
            )
            // Cloudflare protects the whole site; the interceptor solves/retries challenges.
            val response = app.get(url, headers = headers, interceptor = cloudflare)
            if (response.code in 200..299) response.text else null
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    private fun ListingItem.toSearchResponse(): SearchResponse {
        return newMovieSearchResponse(title, url, TvType.Movie) {
            this.posterUrl = this@toSearchResponse.posterUrl
            if (this@toSearchResponse.isHd) this.quality = SearchQuality.HD
        }
    }

    private fun String.enc(): String = URLEncoder.encode(this, "UTF-8")
}
