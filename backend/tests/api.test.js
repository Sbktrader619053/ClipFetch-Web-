const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createApp } = require('../src/app');
const { ExtractionError } = require('../src/services/ytDlpService');
const { validateVideoUrl, validateFormatId, sanitizeDownloadFilename } = require('../src/utils/urlValidator');

function startTestServer(ytDlpServiceOverrides = {}, configOverrides = {}) {
  const defaultService = {
    async checkAvailability() {
      return { ytDlpAvailable: true, ytDlpVersion: '2026.01.01', ffmpegAvailable: true };
    },
    async extractMetadata(url, platform) {
      return {
        platform,
        sourceUrl: url,
        title: `Sample ${platform} Clip`,
        uploader: '@creator',
        thumbnail: 'https://cdn.example.com/thumb.jpg',
        durationSeconds: 34,
        formats: [
          {
            formatId: 'mp4_720p',
            label: '720p MP4',
            ext: 'mp4',
            resolution: '720x1280',
            fileSizeBytes: 5242880,
            hasAudio: true,
            requiresMerge: false,
          },
        ],
      };
    },
    async downloadToTempFile(_url, _formatId, title) {
      const payload = Buffer.from('FAKE_MP4_STREAM_PAYLOAD_FOR_TESTING');
      let cleaned = false;
      return {
        filePath: '/tmp/isolated/video.mp4',
        fileSize: payload.length,
        fileName: sanitizeDownloadFilename(title || 'sample', 'mp4'),
        contentType: 'video/mp4',
        createReadStream: () => Readable.from(payload),
        async cleanup() {
          cleaned = true;
        },
        wasCleaned: () => cleaned,
      };
    },
    ...ytDlpServiceOverrides,
  };

  const app = createApp({ ytDlpService: defaultService, config: configOverrides });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('URL validator allows TikTok, Facebook, Instagram HTTPS URLs and blocks SSRF/invalid domains', () => {
  assert.equal(validateVideoUrl('https://www.tiktok.com/@creator/video/123456').platform, 'TikTok');
  assert.equal(validateVideoUrl('https://vm.tiktok.com/ZM12345/').platform, 'TikTok');
  assert.equal(validateVideoUrl('https://fb.watch/abc123/').platform, 'Facebook');
  assert.equal(validateVideoUrl('https://www.instagram.com/reel/Cxyz123/').platform, 'Instagram');

  // Blocked cases
  assert.equal(validateVideoUrl('http://www.tiktok.com/@user/video/1').valid, false);
  assert.equal(validateVideoUrl('https://127.0.0.1/admin').valid, false);
  assert.equal(validateVideoUrl('https://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateVideoUrl('https://localhost:3000/test').valid, false);
  assert.equal(validateVideoUrl('https://user:pass@www.tiktok.com/video/1').valid, false);
  assert.equal(validateVideoUrl('https://example.com/video.mp4').valid, false);
  assert.equal(validateVideoUrl('javascript:alert(1)').valid, false);
});

test('Format ID validator rejects CLI flag injection attempts', () => {
  assert.equal(validateFormatId('best').valid, true);
  assert.equal(validateFormatId('137').valid, true);
  assert.equal(validateFormatId('mp4-720p_hd').valid, true);
  assert.equal(validateFormatId('--exec=whoami').valid, false);
  assert.equal(validateFormatId('../etc/passwd').valid, false);
  assert.equal(validateFormatId('18; rm -rf /').valid, false);
});

test('GET /api/health returns service status and engine readiness', async () => {
  const srv = await startTestServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, 'ok');
    assert.equal(data.ytDlpAvailable, true);
    assert.equal(data.ffmpegAvailable, true);
    assert.deepEqual(data.supportedPlatforms, ['TikTok', 'Facebook', 'Instagram']);
  } finally {
    await srv.close();
  }
});

test('POST /api/extract validates domains and extracts supported videos', async () => {
  const srv = await startTestServer();
  try {
    // Reject unsupported domain
    const badRes = await fetch(`${srv.baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://evil.example.org/video' }),
    });
    assert.equal(badRes.status, 400);
    const badData = await badRes.json();
    assert.equal(badData.code, 'INVALID_URL');

    // Accept TikTok URL
    const okRes = await fetch(`${srv.baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.tiktok.com/@creator/video/999' }),
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.platform, 'TikTok');
    assert.equal(okData.formats.length, 1);
    assert.equal(okData.formats[0].formatId, 'mp4_720p');
  } finally {
    await srv.close();
  }
});

test('POST /api/extract handles timeout errors cleanly without leaking internals', async () => {
  const srv = await startTestServer({
    async extractMetadata() {
      throw new ExtractionError('The video extraction timed out. Please try again in a moment.', 504, 'TIMEOUT');
    },
  });
  try {
    const res = await fetch(`${srv.baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.instagram.com/reel/abc123/' }),
    });
    assert.equal(res.status, 504);
    const data = await res.json();
    assert.equal(data.code, 'TIMEOUT');
    assert.equal('stack' in data, false);
  } finally {
    await srv.close();
  }
});

test('POST /api/download streams video with safe headers and runs temp cleanup', async () => {
  let cleanupCalled = false;
  const srv = await startTestServer({
    async downloadToTempFile(_url, _formatId, title) {
      const payload = Buffer.from('CLIPFETCH_VIDEO_BYTES');
      return {
        filePath: '/tmp/test/video.mp4',
        fileSize: payload.length,
        fileName: sanitizeDownloadFilename(title, 'mp4'),
        contentType: 'video/mp4',
        createReadStream: () => Readable.from(payload),
        async cleanup() {
          cleanupCalled = true;
        },
      };
    },
  });

  try {
    // Reject bad formatId
    const badFormat = await fetch(`${srv.baseUrl}/api/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://fb.watch/test123/',
        formatId: '--exec',
      }),
    });
    assert.equal(badFormat.status, 400);

    // Stream valid download
    const res = await fetch(`${srv.baseUrl}/api/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://fb.watch/test123/',
        formatId: 'mp4_720p',
        title: '../../My Cool Video!!',
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'video/mp4');
    assert.equal(res.headers.get('content-disposition'), 'attachment; filename="My_Cool_Video.mp4"');
    const bodyText = await res.text();
    assert.equal(bodyText, 'CLIPFETCH_VIDEO_BYTES');

    // Allow finish listener to complete
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(cleanupCalled, true);
  } finally {
    await srv.close();
  }
});
