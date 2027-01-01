import test from 'node:test';
import assert from 'node:assert/strict';
import {
  _test,
  createProxyUrl,
  isProxyCandidate,
  resetHlsProxyForTests,
} from '../src/hlsproxy.js';

const { parseMasterVariants, parseMediaPlaylist, parseTsGops, plannedGopCount, shouldSplitSegment } = _test;

test('parseMasterVariants resolves variant URLs and rejects media playlists', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720',
    'https://v3.hlsfastio.workers.dev/ep/abc/v.m3u8?t=1',
    '#EXT-X-STREAM-INF:BANDWIDTH=900000',
    '/relative/variant.m3u8',
  ].join('\n');
  assert.deepEqual(parseMasterVariants(master, 'https://v6.hlsfasthub.workers.dev/ep/abc'), [
    'https://v3.hlsfastio.workers.dev/ep/abc/v.m3u8?t=1',
    'https://v6.hlsfasthub.workers.dev/relative/variant.m3u8',
  ]);
  const media = '#EXTM3U\n#EXTINF:40,\nhttps://v4.hlsfastedge.workers.dev/c/a\n';
  assert.equal(parseMasterVariants(media, 'https://x/y'), null);
});

test('parseMediaPlaylist extracts segments and flags', () => {
  const media = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:48',
    '#EXT-X-MEDIA-SEQUENCE:4',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXTINF:40,',
    'https://v4.hlsfastedge.workers.dev/c/a',
    '#EXTINF:32,',
    'https://v4.hlsfastedge.workers.dev/c/b',
    '#EXTINF:2.84,',
    'https://v4.hlsfastedge.workers.dev/c/c',
    '#EXT-X-ENDLIST',
  ].join('\n');
  const parsed = parseMediaPlaylist(media, 'https://x/y');
  assert.deepEqual(parsed.segments.map((segment) => segment.duration), [40, 32, 2.84]);
  assert.deepEqual(parsed.segments.map((segment) => plannedGopCount(segment.duration)), [20, 16, 1]);
  assert.equal(parsed.mediaSequence, 4);
  assert.equal(parsed.version, 3);
  assert.equal(parsed.endlist, true);
  assert.equal(parsed.hasMapOrKey, false);

  const fmp4 = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:10,\nseg.m4s\n';
  assert.equal(parseMediaPlaylist(fmp4, 'https://x/y').hasMapOrKey, true);
});

test('shouldSplitSegment only targets long worker segments', () => {
  assert.equal(shouldSplitSegment({ duration: 40, url: 'https://v4.hlsfastedge.workers.dev/c/abc' }), true);
  assert.equal(shouldSplitSegment({ duration: 40, url: 'https://cdn.example.com/c/abc' }), false);
  assert.equal(shouldSplitSegment({ duration: 4, url: 'https://v4.hlsfastedge.workers.dev/c/abc' }), false);
  assert.equal(shouldSplitSegment({ duration: 40, url: 'not a url' }), false);
});

test('createProxyUrl wraps only worker /ep/ stream URLs', () => {
  assert.equal(isProxyCandidate('https://v2.hlsfastnet.workers.dev/ep/abc?t=1'), true);
  assert.equal(isProxyCandidate('https://v2.hlsfastnet.workers.dev/c/abc'), false);
  assert.equal(isProxyCandidate('https://toonix.bond/ep/abc'), false);
  const wrapped = createProxyUrl('https://addon.example.com/', 'https://v2.hlsfastnet.workers.dev/ep/abc?t=1');
  assert.match(wrapped, /^https:\/\/addon\.example\.com\/hls\/[a-f0-9]{24}\/index\.m3u8$/);
  const untouched = 'https://toonix.bond/api/stream/s/abc?t=1';
  assert.equal(createProxyUrl('https://addon.example.com', untouched), untouched);
  resetHlsProxyForTests();
});

// Build a minimal MPEG-TS stream with PAT, PMT and keyframe-led video PES packets.
function buildSyntheticTs(gopCount = 3, packetsPerGop = 3, ptsStart = 90000 * 2) {
  const packet = (pid, payload, pusi = false, start = false) => {
    const buf = Buffer.alloc(188, 0xff);
    buf[0] = 0x47;
    buf[1] = ((pusi ? 0x40 : 0) | (start ? 0x40 : 0)) | ((pid >> 8) & 0x1f);
    buf[2] = pid & 0xff;
    buf[3] = 0x10; // payload only
    payload.copy(buf, 4);
    return buf;
  };
  const pat = Buffer.alloc(20);
  pat[0] = 0; // pointer field
  pat[1] = 0x00; // table id
  pat[2] = 0xb0;
  pat[3] = 13;
  pat[4] = 0x00; pat[5] = 0x01; // transport stream id
  pat[6] = 0xc1; pat[7] = 0; pat[8] = 0;
  pat[9] = 0x00; pat[10] = 0x01; // program 1
  pat[11] = 0xe1; pat[12] = 0x00; // PMT pid 0x100
  const pmt = Buffer.alloc(24);
  pmt[0] = 0;
  pmt[1] = 0x02; // table id
  pmt[2] = 0xb0;
  pmt[3] = 18;
  pmt[4] = 0x00; pmt[5] = 0x01;
  pmt[6] = 0xc1; pmt[7] = 0; pmt[8] = 0;
  pmt[9] = 0xe1; pmt[10] = 0x00; // PCR pid
  pmt[11] = 0xf0; pmt[12] = 0x00; // program info length
  pmt[13] = 0x1b; // H.264
  pmt[14] = 0xe1; pmt[15] = 0x00; // ES pid 0x100
  pmt[16] = 0xf0; pmt[17] = 0x00;
  const packets = [packet(0, pat, true), packet(0x100, pmt, true)];
  const encodePts = (ticks) => Buffer.from([
    0x21 | ((Math.floor(ticks / 4294967296) & 0x07) << 1),
    Math.floor(ticks / 4194304) & 0xff,
    0x01 | ((Math.floor(ticks / 32768) & 0x7f) << 1),
    Math.floor(ticks / 128) & 0xff,
    0x01 | ((ticks & 0x7f) << 1),
  ]);
  for (let gop = 0; gop < gopCount; gop++) {
    for (let i = 0; i < packetsPerGop; i++) {
      const payload = Buffer.alloc(184, 0xff);
      if (i === 0) {
        payload[0] = 0; payload[1] = 0; payload[2] = 1; payload[3] = 0xe0;
        payload[4] = 0; payload[5] = 0;
        payload[6] = 0x80; // flags 1
        payload[7] = 0x80; // PTS present
        payload[8] = 5;
        encodePts(ptsStart + gop * 2 * 90000).copy(payload, 9);
        payload[14] = 0; payload[15] = 0; payload[16] = 0; payload[17] = 1; payload[18] = 0x65; // IDR
      } else {
        payload[0] = 0; payload[1] = 0; payload[2] = 1; payload[3] = 0x41; // non-IDR
      }
      packets.push(packet(0x100, payload, i === 0));
    }
  }
  return Buffer.concat(packets);
}

test('parseTsGops splits TS into keyframe-aligned slices', () => {
  const ts = buildSyntheticTs(4, 3);
  const parsed = parseTsGops(ts, { includeTail: true });
  assert.ok(parsed);
  assert.equal(parsed.videoPid, 0x100);
  assert.equal(parsed.patPmt.length, 2);
  assert.equal(parsed.slices.length, 4);
  assert.equal(parsed.slices[0].start, 2 * 188);
  assert.equal(parsed.slices[3].end, bulkLength(ts));
  for (const slice of parsed.slices) {
    assert.equal(ts[slice.start], 0x47);
    assert.ok(slice.end > slice.start);
  }
  // Without the tail only GOPs followed by another keyframe are returned.
  const partial = parseTsGops(ts.subarray(0, 6 * 188 + 10), { includeTail: false });
  assert.ok(partial);
  assert.equal(partial.slices.length, 1);
  assert.equal(partial.slices[0].complete, true);
  assert.equal(parseTsGops(Buffer.from('not transport stream')), null);
});

function bulkLength(buffer) {
  return Math.floor(buffer.length / 188) * 188;
}
