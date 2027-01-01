package com.dragontoons

import android.content.Context
import android.util.Log
import com.lagradost.cloudstream3.app
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.security.MessageDigest
import java.util.Collections
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Localhost HLS proxy that splits long (~40 s, 12-15 MB) `.workers.dev` MPEG-TS segments into
 * ~2 s keyframe-aligned sub-segments, streams and parses them progressively as bytes arrive,
 * and prefetches upcoming segments to disk so playback start and seeking are near-instant.
 */
object DragontoonsHlsProxy {
    private const val TAG = "DragontoonsHlsProxy"
    private const val TS_PACKET = 188
    private const val TARGET_GOP_SECONDS = 2.0
    private const val PARSE_STEP_BYTES = 256 * 1024
    private const val PREFETCH_AHEAD = 2
    private const val MAX_SESSIONS = 6
    private const val MAX_DISK_BYTES = 150L * 1024 * 1024
    private const val SESSION_IDLE_MS = 45L * 60 * 1000

    private val lock = Any()
    private var serverSocket: ServerSocket? = null
    private var port: Int = -1
    private var cacheRoot: File = File(System.getProperty("java.io.tmpdir") ?: "/tmp", "dragontoons_hls")
    private val serverExecutor: ExecutorService = Executors.newCachedThreadPool()
    private val downloadExecutor: ExecutorService = Executors.newFixedThreadPool(4)
    private val sessions = Collections.synchronizedMap(LinkedHashMap<String, Session>(16, 0.75f, true))

    private val httpClient: OkHttpClient by lazy {
        app.baseClient.newBuilder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .build()
    }

    fun init(context: Context) {
        cacheRoot = File(context.applicationContext.cacheDir, "dragontoons_hls")
    }

    fun isCandidate(url: String): Boolean {
        val parsed = runCatching { URL(url) }.getOrNull() ?: return false
        if (parsed.protocol != "https" && parsed.protocol != "http") return false
        val host = parsed.host.lowercase()
        val path = parsed.path.lowercase()
        return (host.endsWith(".workers.dev") && path.contains("/ep/")) ||
            path.contains("/api/stream/")
    }

    fun wrap(url: String, headers: Map<String, String>): String {
        val p = ensureStarted() ?: return url
        val id = UUID.randomUUID().toString().replace("-", "").take(24)
        val session = Session(id, url, headers)
        synchronized(sessions) {
            sessions[id] = session
            evictOldSessionsLocked()
        }
        return "http://127.0.0.1:$p/hls/$id/index.m3u8"
    }

    private fun ensureStarted(): Int? {
        synchronized(lock) {
            if (serverSocket != null && port > 0 && !serverSocket!!.isClosed) return port
            return runCatching {
                val ss = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
                serverSocket = ss
                port = ss.localPort
                val acceptThread = Thread({
                    while (!ss.isClosed) {
                        try {
                            val client = ss.accept()
                            serverExecutor.execute { handleClient(client) }
                        } catch (_: Throwable) {
                            if (ss.isClosed) break
                        }
                    }
                }, "DragontoonsHlsProxy-Accept")
                acceptThread.isDaemon = true
                acceptThread.start()
                port
            }.onFailure {
                Log.w(TAG, "Failed to start local HLS proxy: ${it.message}")
            }.getOrNull()
        }
    }

    private fun evictOldSessionsLocked() {
        val now = System.currentTimeMillis()
        val iter = sessions.entries.iterator()
        while (iter.hasNext()) {
            val entry = iter.next()
            if (now - entry.value.lastAccess.get() > SESSION_IDLE_MS) {
                entry.value.close()
                iter.remove()
            }
        }
        while (sessions.size > MAX_SESSIONS) {
            val oldest = sessions.entries.firstOrNull() ?: break
            oldest.value.close()
            sessions.remove(oldest.key)
        }
    }

    // ---------------------------------------------------------------- HTTP Server

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 30_000
            val input = BufferedInputStream(sock.getInputStream())
            val output = BufferedOutputStream(sock.getOutputStream())
            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(' ')
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val rawTarget = parts[1].substringBefore('?')
            // Drain headers
            while (true) {
                val line = readLine(input) ?: break
                if (line.isEmpty()) break
            }

            if (method == "OPTIONS") {
                sendHeaders(output, 204, "text/plain", 0)
                output.flush()
                return
            }
            if (method != "GET" && method != "HEAD") {
                sendText(output, 405, "Method not allowed", "text/plain; charset=utf-8", method == "HEAD")
                return
            }

            val headOnly = method == "HEAD"
            val match = REQUEST_RE.matchEntire(rawTarget)
            if (match == null) {
                sendText(output, 404, "Not found", "text/plain; charset=utf-8", headOnly)
                return
            }

            val sessionId = match.groupValues[1]
            val resource = match.groupValues[2]
            val session = synchronized(sessions) { sessions[sessionId] }
            if (session == null) {
                sendText(output, 404, "Session expired", "text/plain; charset=utf-8", headOnly)
                return
            }
            session.lastAccess.set(System.currentTimeMillis())

            try {
                when {
                    resource == "index.m3u8" -> serveIndex(session, output, headOnly)
                    resource.startsWith("v/") -> {
                        val vIdx = match.groupValues[3].toIntOrNull() ?: 0
                        serveVariant(session, vIdx, output, headOnly)
                    }
                    resource.startsWith("g/") -> {
                        val vIdx = match.groupValues[4].toIntOrNull() ?: 0
                        val segIdx = match.groupValues[5].toIntOrNull() ?: 0
                        val gopIdx = match.groupValues[6].toIntOrNull() ?: 0
                        serveGop(session, vIdx, segIdx, gopIdx, output, headOnly)
                    }
                    else -> sendText(output, 404, "Not found", "text/plain; charset=utf-8", headOnly)
                }
            } catch (e: Throwable) {
                Log.w(TAG, "Request $rawTarget failed: ${e.message}")
                runCatching {
                    sendText(output, 502, e.message ?: "Upstream error", "text/plain; charset=utf-8", headOnly)
                }
            }
        }
    }

    private fun readLine(input: BufferedInputStream): String? {
        val baos = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b == -1) return if (baos.size() == 0) null else baos.toString("UTF-8")
            if (b == '\n'.code) break
            if (b != '\r'.code) baos.write(b)
        }
        return baos.toString("UTF-8")
    }

    private fun sendHeaders(output: BufferedOutputStream, status: Int, contentType: String, contentLength: Int) {
        val statusText = when (status) {
            200 -> "OK"
            204 -> "No Content"
            404 -> "Not Found"
            405 -> "Method Not Allowed"
            else -> "Bad Gateway"
        }
        val headers = buildString {
            append("HTTP/1.1 ").append(status).append(' ').append(statusText).append("\r\n")
            append("Content-Type: ").append(contentType).append("\r\n")
            append("Content-Length: ").append(contentLength).append("\r\n")
            append("Connection: close\r\n")
            append("Cache-Control: no-store\r\n")
            append("Access-Control-Allow-Origin: *\r\n")
            append("\r\n")
        }
        output.write(headers.toByteArray(Charsets.UTF_8))
    }

    private fun sendText(output: BufferedOutputStream, status: Int, text: String, contentType: String, headOnly: Boolean) {
        val bytes = text.toByteArray(Charsets.UTF_8)
        sendHeaders(output, status, contentType, bytes.size)
        if (!headOnly && bytes.isNotEmpty()) output.write(bytes)
        output.flush()
    }

    private fun sendBytes(output: BufferedOutputStream, status: Int, bytes: ByteArray, contentType: String, headOnly: Boolean) {
        sendHeaders(output, status, contentType, bytes.size)
        if (!headOnly && bytes.isNotEmpty()) output.write(bytes)
        output.flush()
    }

    // ---------------------------------------------------------------- Playlist handling

    private fun serveIndex(session: Session, output: BufferedOutputStream, headOnly: Boolean) {
        ensureVariantsLoaded(session)
        if (session.isMaster) {
            val playlist = buildMasterPlaylist(session)
            sendText(output, 200, playlist, "application/vnd.apple.mpegurl", headOnly)
            return
        }
        val variant = session.variants.firstOrNull()
            ?: throw IllegalStateException("No playlist variants")
        serveVariantPlaylist(session, variant, output, headOnly)
    }

    private fun serveVariant(session: Session, variantIndex: Int, output: BufferedOutputStream, headOnly: Boolean) {
        ensureVariantsLoaded(session)
        val variant = session.variants.getOrNull(variantIndex)
            ?: throw IllegalStateException("Variant $variantIndex not found")
        ensureMediaLoaded(session, variant)
        serveVariantPlaylist(session, variant, output, headOnly)
    }

    private fun serveVariantPlaylist(session: Session, variant: Variant, output: BufferedOutputStream, headOnly: Boolean) {
        val text = if (variant.split) {
            if (!variant.prefetchStarted.getAndSet(true)) {
                schedulePrefetch(session, variant, 0)
            }
            buildSplitPlaylist(session, variant)
        } else {
            buildPassThroughPlaylist(variant)
        }
        sendText(output, 200, text, "application/vnd.apple.mpegurl", headOnly)
    }

    private fun ensureVariantsLoaded(session: Session) {
        if (session.variantsLoaded.get()) return
        synchronized(session.loadLock) {
            if (session.variantsLoaded.get()) return
            val (text, finalUrl) = fetchText(session.originalUrl, session.headers)
            val master = parseMasterVariants(text, finalUrl)
            if (master != null && master.isNotEmpty()) {
                session.masterText = text
                session.masterBaseUrl = finalUrl
                session.isMaster = true
                session.variants = master.mapIndexed { idx, info -> Variant(idx, info.url, info.streamInf) }
            } else {
                session.isMaster = false
                val variant = Variant(0, finalUrl, "")
                val parsed = parseMediaPlaylist(text, finalUrl)
                if (parsed.segments.isEmpty()) throw IllegalStateException("Upstream playlist has no segments")
                variant.originalText = text
                variant.playlist = parsed
                variant.split = parsed.segments.any { shouldSplitSegment(it) } && !parsed.hasMapOrKey
                variant.mediaLoaded.set(true)
                session.variants = listOf(variant)
            }
            session.variantsLoaded.set(true)
        }
    }

    private fun ensureMediaLoaded(session: Session, variant: Variant) {
        if (variant.mediaLoaded.get()) return
        synchronized(variant.loadLock) {
            if (variant.mediaLoaded.get()) return
            val (text, finalUrl) = fetchText(variant.url, session.headers)
            val parsed = parseMediaPlaylist(text, finalUrl)
            if (parsed.segments.isEmpty()) throw IllegalStateException("Variant playlist has no segments")
            variant.originalText = text
            variant.playlist = parsed
            variant.split = parsed.segments.any { shouldSplitSegment(it) } && !parsed.hasMapOrKey
            variant.mediaLoaded.set(true)
        }
    }

    private fun buildMasterPlaylist(session: Session): String {
        val lines = session.masterText.split(Regex("\\r?\\n"))
        val out = ArrayList<String>(lines.size)
        var vIdx = 0
        var expectUri = false
        for (line in lines) {
            val trimmed = line.trim()
            if (trimmed.isEmpty()) continue
            if (trimmed.startsWith("#EXT-X-STREAM-INF", ignoreCase = true)) {
                out += line
                expectUri = true
                continue
            }
            if (trimmed.startsWith("#")) {
                out += line
                continue
            }
            if (expectUri) {
                out += "/hls/${session.id}/v/${vIdx++}.m3u8"
                expectUri = false
            } else {
                out += resolveUri(trimmed, session.masterBaseUrl) ?: line
            }
        }
        return out.joinToString("\n") + "\n"
    }

    private fun buildSplitPlaylist(session: Session, variant: Variant): String {
        val playlist = variant.playlist ?: return ""
        var maxSub = 0.0
        val body = ArrayList<String>(playlist.segments.size * 24)
        for ((segIdx, seg) in playlist.segments.withIndex()) {
            val count = plannedGopCount(seg.duration)
            val subDur = seg.duration / count
            maxSub = max(maxSub, subDur)
            for (gop in 0 until count) {
                body += "#EXTINF:${String.format(java.util.Locale.US, "%.6f", subDur)},"
                body += "/hls/${session.id}/g/${variant.index}/$segIdx/$gop.ts"
            }
        }
        val header = listOf(
            "#EXTM3U",
            "#EXT-X-VERSION:3",
            "#EXT-X-TARGETDURATION:${max(1, ceil(maxSub).toInt())}",
            "#EXT-X-MEDIA-SEQUENCE:${playlist.mediaSequence}",
            "#EXT-X-PLAYLIST-TYPE:VOD",
            "#EXT-X-INDEPENDENT-SEGMENTS"
        )
        return (header + body + "#EXT-X-ENDLIST").joinToString("\n") + "\n"
    }

    private fun buildPassThroughPlaylist(variant: Variant): String {
        val lines = variant.originalText.split(Regex("\\r?\\n"))
        return lines.joinToString("\n") { line ->
            val trimmed = line.trim()
            if (trimmed.isEmpty() || trimmed.startsWith("#")) line
            else resolveUri(trimmed, variant.url) ?: line
        }
    }

    // ---------------------------------------------------------------- Segment / GOP serving

    private fun serveGop(
        session: Session,
        variantIndex: Int,
        segIndex: Int,
        gopIndex: Int,
        output: BufferedOutputStream,
        headOnly: Boolean,
    ) {
        ensureVariantsLoaded(session)
        val variant = session.variants.getOrNull(variantIndex)
            ?: throw IllegalStateException("Variant $variantIndex not found")
        ensureMediaLoaded(session, variant)
        val playlist = variant.playlist
            ?: throw IllegalStateException("Variant playlist not loaded")
        if (segIndex !in playlist.segments.indices) {
            sendText(output, 404, "Segment not found", "text/plain; charset=utf-8", headOnly)
            return
        }

        val job = ensureJob(session, variant, segIndex)
        job.lastUsed.set(System.currentTimeMillis())
        schedulePrefetch(session, variant, segIndex + 1)

        if (headOnly) {
            sendBytes(output, 200, ByteArray(0), "video/mp2t", true)
            return
        }

        val bytes = readSliceFromJob(job, gopIndex, plannedGopCount(playlist.segments[segIndex].duration))
        sendBytes(output, 200, bytes, "video/mp2t", false)
    }

    private fun ensureJob(session: Session, variant: Variant, segIndex: Int): SegmentJob {
        val key = "${variant.index}:$segIndex"
        session.jobs[key]?.let { existing ->
            if (!existing.evicted.get() && existing.error == null) return existing
        }
        val seg = variant.playlist!!.segments[segIndex]
        val job = SegmentJob(key, seg.url, session)
        val prev = session.jobs.putIfAbsent(key, job)
        if (prev != null && !prev.evicted.get() && prev.error == null) return prev
        session.jobs[key] = job
        downloadExecutor.execute { pumpJob(session, job) }
        return job
    }

    private fun schedulePrefetch(session: Session, variant: Variant, fromIndex: Int) {
        val playlist = variant.playlist ?: return
        variant.wantedFrom.set(fromIndex)
        if (!variant.prefetchRunning.compareAndSet(false, true)) return
        downloadExecutor.execute {
            try {
                while (!session.closed.get()) {
                    val start = variant.wantedFrom.get()
                    val end = min(playlist.segments.lastIndex, start + PREFETCH_AHEAD)
                    var nextIdx = -1
                    for (i in start..end) {
                        val existing = session.jobs["${variant.index}:$i"]
                        if (existing == null || existing.evicted.get()) {
                            nextIdx = i
                            break
                        }
                    }
                    if (nextIdx == -1) break
                    val job = ensureJob(session, variant, nextIdx)
                    waitForCompletion(job)
                }
            } finally {
                variant.prefetchRunning.set(false)
            }
        }
    }

    private fun waitForCompletion(job: SegmentJob) {
        job.lock.withLock {
            while (!job.complete.get() && job.error == null && !job.session.closed.get()) {
                job.cond.await(1000, TimeUnit.MILLISECONDS)
            }
        }
    }

    private fun readSliceFromJob(job: SegmentJob, gopIndex: Int, plannedCount: Int): ByteArray {
        job.lock.withLock {
            while (!job.complete.get() && job.error == null && job.slices.size <= gopIndex && !job.session.closed.get()) {
                job.cond.await(500, TimeUnit.MILLISECONDS)
            }
            job.error?.let { throw it }
            if (!job.complete.get()) {
                val slice = job.slices[gopIndex]
                val buf = job.buffer ?: ByteArray(0)
                val out = ByteArrayOutputStream(job.patPmtBytes.size + (slice.end - slice.start))
                out.write(job.patPmtBytes)
                out.write(buf, slice.start, slice.end - slice.start)
                return out.toByteArray()
            }
        }

        val slices = job.slices
        if (slices.isEmpty()) return ByteArray(0)
        val clampedIdx = min(gopIndex, slices.lastIndex)
        val startOffset = slices[clampedIdx].start
        val endOffset = if (gopIndex == plannedCount - 1 && slices.size > plannedCount) {
            slices.last().end
        } else {
            slices[clampedIdx].end
        }
        val length = max(0, endOffset - startOffset)
        val file = job.file ?: return ByteArray(0)
        val chunk = ByteArray(length)
        RandomAccessFile(file, "r").use { raf ->
            raf.seek(startOffset.toLong())
            raf.readFully(chunk)
        }
        val out = ByteArrayOutputStream(job.patPmtBytes.size + length)
        out.write(job.patPmtBytes)
        out.write(chunk)
        return out.toByteArray()
    }

    private fun pumpJob(session: Session, job: SegmentJob) {
        try {
            val reqBuilder = Request.Builder().url(job.url)
            session.headers.forEach { (k, v) -> reqBuilder.header(k, v) }
            httpClient.newCall(reqBuilder.build()).execute().use { resp ->
                if (!resp.isSuccessful) {
                    throw IllegalStateException("HTTP ${resp.code} for ${job.url}")
                }
                val body = resp.body ?: throw IllegalStateException("Empty body for ${job.url}")
                val stream = body.byteStream()
                val acc = ByteArrayOutputStream()
                val buf = ByteArray(64 * 1024)
                var sinceParse = 0
                while (!session.closed.get()) {
                    val read = stream.read(buf)
                    if (read == -1) break
                    acc.write(buf, 0, read)
                    sinceParse += read
                    if (sinceParse >= PARSE_STEP_BYTES) {
                        sinceParse = 0
                        val snapshot = acc.toByteArray()
                        val parsed = parseTsGops(snapshot, includeTail = false)
                        job.lock.withLock {
                            job.buffer = snapshot
                            if (parsed != null) {
                                job.slices = parsed.slices
                                job.patPmtBytes = parsed.patPmtBytes
                            }
                            job.cond.signalAll()
                        }
                    }
                }
                val full = acc.toByteArray()
                val parsed = parseTsGops(full, includeTail = true)
                val slices = parsed?.slices?.takeIf { it.isNotEmpty() }
                    ?: listOf(GopSlice(0, full.size))
                val patPmt = parsed?.patPmtBytes ?: ByteArray(0)

                val dir = File(cacheRoot, session.id).apply { mkdirs() }
                val file = File(dir, sha1(job.url) + ".ts")
                file.writeBytes(full)

                job.lock.withLock {
                    job.slices = slices
                    job.patPmtBytes = patPmt
                    job.file = file
                    job.buffer = null
                    job.complete.set(true)
                    job.cond.signalAll()
                }
                session.recordDiskFile(job.key, file, full.size.toLong())
            }
        } catch (e: Throwable) {
            job.lock.withLock {
                job.error = e
                job.cond.signalAll()
            }
        }
    }

    // ---------------------------------------------------------------- TS GOP parser

    private data class GopSlice(val start: Int, val end: Int)
    private data class TsParseResult(val slices: List<GopSlice>, val patPmtBytes: ByteArray)

    private fun parseTsGops(buffer: ByteArray, includeTail: Boolean): TsParseResult? {
        if (buffer.size < TS_PACKET || (buffer[0].toInt() and 0xFF) != 0x47) return null
        val packetCount = buffer.size / TS_PACKET

        var pmtPid = -1
        var patPacket: ByteArray? = null
        for (i in 0 until packetCount) {
            if (pmtPid != -1) break
            val off = i * TS_PACKET
            if ((buffer[off].toInt() and 0xFF) != 0x47) continue
            val pid = ((buffer[off + 1].toInt() and 0x1F) shl 8) or (buffer[off + 2].toInt() and 0xFF)
            if (pid != 0) continue
            val afc = (buffer[off + 3].toInt() ushr 4) and 3
            var start = off + 4
            if ((afc and 2) != 0) start = off + 5 + (buffer[off + 4].toInt() and 0xFF)
            if ((afc and 1) == 0 || (buffer[off + 1].toInt() and 0x40) == 0) continue
            if (start >= off + TS_PACKET) continue
            if (patPacket == null) patPacket = buffer.copyOfRange(off, off + TS_PACKET)
            val p = start + 1 + (buffer[start].toInt() and 0xFF)
            if (p + 8 > off + TS_PACKET) continue
            val sectionLength = ((buffer[p + 1].toInt() and 0x0F) shl 8) or (buffer[p + 2].toInt() and 0xFF)
            val end = min(p + 3 + sectionLength - 4, off + TS_PACKET)
            var q = p + 8
            while (q + 4 <= end) {
                val program = ((buffer[q].toInt() and 0x1F) shl 8) or (buffer[q + 1].toInt() and 0xFF)
                val pidVal = ((buffer[q + 2].toInt() and 0x1F) shl 8) or (buffer[q + 3].toInt() and 0xFF)
                if (program != 0 && pidVal != 0) {
                    pmtPid = pidVal
                    break
                }
                q += 4
            }
        }
        if (pmtPid == -1 || patPacket == null) return null

        var pmtPacket: ByteArray? = null
        var videoPid = -1
        var videoStreamType = 0x1B
        for (i in 0 until packetCount) {
            if (videoPid != -1) break
            val off = i * TS_PACKET
            if ((buffer[off].toInt() and 0xFF) != 0x47) continue
            val pid = ((buffer[off + 1].toInt() and 0x1F) shl 8) or (buffer[off + 2].toInt() and 0xFF)
            if (pid != pmtPid) continue
            val afc = (buffer[off + 3].toInt() ushr 4) and 3
            var start = off + 4
            if ((afc and 2) != 0) start = off + 5 + (buffer[off + 4].toInt() and 0xFF)
            if ((afc and 1) == 0 || (buffer[off + 1].toInt() and 0x40) == 0) continue
            if (start >= off + TS_PACKET) continue
            if (pmtPacket == null) pmtPacket = buffer.copyOfRange(off, off + TS_PACKET)
            val p = start + 1 + (buffer[start].toInt() and 0xFF)
            if (p + 12 > off + TS_PACKET) continue
            val sectionLength = ((buffer[p + 1].toInt() and 0x0F) shl 8) or (buffer[p + 2].toInt() and 0xFF)
            val end = min(p + 3 + sectionLength - 4, off + TS_PACKET)
            val infoLength = ((buffer[p + 10].toInt() and 0x0F) shl 8) or (buffer[p + 11].toInt() and 0xFF)
            var q = p + 12 + infoLength
            while (q + 5 <= end) {
                val streamType = buffer[q].toInt() and 0xFF
                val esPid = ((buffer[q + 1].toInt() and 0x1F) shl 8) or (buffer[q + 2].toInt() and 0xFF)
                val esInfoLength = ((buffer[q + 3].toInt() and 0x0F) shl 8) or (buffer[q + 4].toInt() and 0xFF)
                if ((streamType == 0x1B || streamType == 0x24 || streamType == 0x02) && videoPid == -1) {
                    videoPid = esPid
                    videoStreamType = streamType
                }
                q += 5 + esInfoLength
            }
        }
        if (videoPid == -1 || pmtPacket == null) return null

        val keyframePackets = ArrayList<Int>()
        val pes = ByteArrayOutputStream()
        var pesPacketStart = 0

        fun flushPes() {
            if (pes.size() < 10) {
                pes.reset()
                return
            }
            val data = pes.toByteArray()
            pes.reset()
            if (data[0] != 0.toByte() || data[1] != 0.toByte() || data[2] != 1.toByte()) return
            val headerLen = data[8].toInt() and 0xFF
            var offset = 9 + headerLen
            while (offset + 3 < data.size) {
                if (data[offset] == 0.toByte() && data[offset + 1] == 0.toByte() && data[offset + 2] == 1.toByte()) {
                    val nal = data[offset + 3].toInt() and 0xFF
                    val isKey = when (videoStreamType) {
                        0x24 -> ((nal ushr 1) and 0x3F) in 16..21
                        else -> (nal and 0x1F) == 5
                    }
                    if (isKey) {
                        keyframePackets += pesPacketStart
                        return
                    }
                    offset += 4
                } else {
                    offset += 1
                }
            }
        }

        for (i in 0 until packetCount) {
            val off = i * TS_PACKET
            if ((buffer[off].toInt() and 0xFF) != 0x47) continue
            val pid = ((buffer[off + 1].toInt() and 0x1F) shl 8) or (buffer[off + 2].toInt() and 0xFF)
            if (pid != videoPid) continue
            val pusi = (buffer[off + 1].toInt() and 0x40) != 0
            val afc = (buffer[off + 3].toInt() ushr 4) and 3
            var start = off + 4
            if ((afc and 2) != 0) start = off + 5 + (buffer[off + 4].toInt() and 0xFF)
            if ((afc and 1) == 0 || start >= off + TS_PACKET) continue
            if (pusi) {
                flushPes()
                pesPacketStart = i
            }
            pes.write(buffer, start, (off + TS_PACKET) - start)
        }
        flushPes()

        if (keyframePackets.isEmpty()) return null
        val slices = ArrayList<GopSlice>(keyframePackets.size)
        for (idx in keyframePackets.indices) {
            if (idx + 1 >= keyframePackets.size && !includeTail) break
            val next = if (idx + 1 < keyframePackets.size) keyframePackets[idx + 1] else packetCount
            slices += GopSlice(keyframePackets[idx] * TS_PACKET, next * TS_PACKET)
        }
        if (slices.isEmpty()) return null
        return TsParseResult(slices, patPacket + pmtPacket)
    }

    // ---------------------------------------------------------------- Playlist parsing & HTTP

    private data class MasterVariantInfo(val url: String, val streamInf: String)
    private data class Segment(val duration: Double, val url: String)
    private data class MediaPlaylist(
        val segments: List<Segment>,
        val mediaSequence: Int,
        val hasMapOrKey: Boolean,
    )

    private fun parseMasterVariants(text: String, baseUrl: String): List<MasterVariantInfo>? {
        if (!text.contains("#EXT-X-STREAM-INF", ignoreCase = true)) return null
        val lines = text.split(Regex("\\r?\\n"))
        val variants = ArrayList<MasterVariantInfo>()
        var pending: String? = null
        for (raw in lines) {
            val line = raw.trim()
            if (line.isEmpty()) continue
            if (line.startsWith("#EXT-X-STREAM-INF", ignoreCase = true)) {
                pending = line
                continue
            }
            if (line.startsWith("#")) {
                if (line.startsWith("#EXTINF", ignoreCase = true)) return null
                continue
            }
            if (pending != null) {
                val url = resolveUri(line, baseUrl)
                if (url != null) variants += MasterVariantInfo(url, pending)
                pending = null
            }
        }
        return variants
    }

    private fun parseMediaPlaylist(text: String, baseUrl: String): MediaPlaylist {
        val lines = text.split(Regex("\\r?\\n"))
        val segments = ArrayList<Segment>()
        var duration: Double? = null
        var mediaSequence = 0
        var hasMapOrKey = false
        for (raw in lines) {
            val line = raw.trim()
            if (line.isEmpty()) continue
            if (line.startsWith("#EXTINF:")) {
                duration = line.substring(8).substringBefore(',').trim().toDoubleOrNull() ?: 0.0
                continue
            }
            if (line.startsWith("#")) {
                when {
                    line.startsWith("#EXT-X-MEDIA-SEQUENCE:", ignoreCase = true) ->
                        mediaSequence = line.substring(22).trim().toIntOrNull() ?: 0
                    line.startsWith("#EXT-X-MAP", ignoreCase = true) ||
                        line.startsWith("#EXT-X-KEY", ignoreCase = true) ||
                        line.startsWith("#EXT-X-BYTERANGE", ignoreCase = true) -> hasMapOrKey = true
                }
                continue
            }
            if (duration != null) {
                val url = resolveUri(line, baseUrl)
                if (url != null) segments += Segment(duration, url)
                duration = null
            }
        }
        return MediaPlaylist(segments, mediaSequence, hasMapOrKey)
    }

    private fun shouldSplitSegment(segment: Segment): Boolean {
        if (segment.duration < 8.0) return false
        val host = runCatching { URL(segment.url).host.lowercase() }.getOrNull() ?: return false
        return host.endsWith(".workers.dev")
    }

    private fun plannedGopCount(duration: Double): Int = max(1, (duration / TARGET_GOP_SECONDS).roundToInt())

    private fun resolveUri(uri: String, baseUrl: String): String? =
        runCatching { URL(URL(baseUrl), uri).toString() }.getOrNull()

    private fun fetchText(url: String, headers: Map<String, String>): Pair<String, String> {
        val req = Request.Builder().url(url).apply {
            headers.forEach { (k, v) -> header(k, v) }
        }.build()
        httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code} for $url")
            val text = resp.body?.string() ?: ""
            return text to resp.request.url.toString()
        }
    }

    private fun sha1(input: String): String {
        val bytes = MessageDigest.getInstance("SHA-1").digest(input.toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }.take(16)
    }

    // ---------------------------------------------------------------- State classes

    private class Variant(
        val index: Int,
        val url: String,
        val streamInf: String,
    ) {
        val loadLock = Any()
        val mediaLoaded = AtomicBoolean(false)
        @Volatile var playlist: MediaPlaylist? = null
        @Volatile var originalText: String = ""
        @Volatile var split: Boolean = false
        val prefetchStarted = AtomicBoolean(false)
        val prefetchRunning = AtomicBoolean(false)
        val wantedFrom = AtomicInteger(0)
    }

    private class SegmentJob(
        val key: String,
        val url: String,
        val session: Session,
    ) {
        val lock = ReentrantLock()
        val cond = lock.newCondition()
        val complete = AtomicBoolean(false)
        val evicted = AtomicBoolean(false)
        val lastUsed = AtomicLong(System.currentTimeMillis())
        @Volatile var buffer: ByteArray? = null
        @Volatile var file: File? = null
        @Volatile var slices: List<GopSlice> = emptyList()
        @Volatile var patPmtBytes: ByteArray = ByteArray(0)
        @Volatile var error: Throwable? = null
    }

    private class DiskEntry(val file: File, val bytes: Long, val lastUsed: Long)

    private class Session(
        val id: String,
        val originalUrl: String,
        val headers: Map<String, String>,
    ) {
        val loadLock = Any()
        val variantsLoaded = AtomicBoolean(false)
        val closed = AtomicBoolean(false)
        val lastAccess = AtomicLong(System.currentTimeMillis())
        @Volatile var isMaster = false
        @Volatile var masterText = ""
        @Volatile var masterBaseUrl = originalUrl
        @Volatile var variants: List<Variant> = emptyList()
        val jobs = ConcurrentHashMap<String, SegmentJob>()
        private val disk = LinkedHashMap<String, DiskEntry>(16, 0.75f, true)
        private var diskBytes = 0L

        @Synchronized
        fun recordDiskFile(key: String, file: File, bytes: Long) {
            disk[key] = DiskEntry(file, bytes, System.currentTimeMillis())
            diskBytes += bytes
            while (diskBytes > MAX_DISK_BYTES && disk.size > 1) {
                val oldest = disk.entries.firstOrNull { it.key != key } ?: break
                disk.remove(oldest.key)
                diskBytes -= oldest.value.bytes
                jobs[oldest.key]?.evicted?.set(true)
                jobs.remove(oldest.key)
                oldest.value.file.delete()
            }
        }

        fun close() {
            closed.set(true)
            jobs.values.forEach { job ->
                job.lock.withLock { job.cond.signalAll() }
            }
            jobs.clear()
            runCatching { File(cacheRoot, id).deleteRecursively() }
        }
    }

    private val REQUEST_RE = Regex("^/hls/([a-f0-9]{24})/(index\\.m3u8|v/(\\d+)\\.m3u8|g/(\\d+)/(\\d+)/(\\d+)\\.ts)$")
}
