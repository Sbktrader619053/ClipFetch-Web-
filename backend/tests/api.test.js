const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createApp } = require('../src/app');
const { ExtractionError, createYtDlpService } = require('../src/services/ytDlpService');
const { validateVideoUrl, validateFormatId, sanitizeDownloadFilename } = require('../src/utils/urlValidator');

function startTestServer(ytDlpServiceOverrides = {}, configOverrides = {}) {
  const defaultService = {
    getCachedAvailability() {
      return {
        ytDlpAvailable: true,
        ytDlpVersion: '2026.01.01',
        ffmpegAvailable: true,
        checked: true,
        lastCheckedAt: new Date().toISOString(),
      };
    },
    async checkAvailability() {
      return this.getCachedAvailability();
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

test('GET /api/health responds immediately without waiting for slow subprocesses and never falsely reports available', async () => {
  let probeCalls = 0;
  let resolveProbes;
  const probeGate = new Promise((resolve) => {
    resolveProbes = resolve;
  });

  const service = createYtDlpService({
    runBinary: async (bin) => {
      probeCalls += 1;
      await probeGate;
      return { stdout: bin.includes('yt-dlp') ? '2026.05.01\n' : 'ffmpeg version 7.0\n', stderr: '' };
    },
  });

  const stopChecks = service.startBackgroundHealthChecks(0);
  const srv = await startTestServer(service);

  try {
    const start = Date.now();
    const res = await fetch(`${srv.baseUrl}/api/health`);
    const elapsedMs = Date.now() - start;

    assert.equal(res.status, 200);
    assert.ok(elapsedMs < 250, `Expected /api/health to respond quickly, took ${elapsedMs}ms`);

    const initial = await res.json();
    assert.equal(initial.status, 'ok');
    assert.equal(initial.ytDlpAvailable, false);
    assert.equal(initial.ytDlpVersion, null);
    assert.equal(initial.ffmpegAvailable, false);
    assert.deepEqual(initial.supportedPlatforms, ['TikTok', 'Facebook', 'Instagram']);
    assert.equal(probeCalls, 2); // yt-dlp + ffmpeg started concurrently via Promise.all

    // Release background probes and verify cache updates
    resolveProbes();
    await new Promise((r) => setTimeout(r, 20));

    const resAfter = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(resAfter.status, 200);
    const updated = await resAfter.json();
    assert.equal(updated.status, 'ok');
    assert.equal(updated.ytDlpAvailable, true);
    assert.equal(updated.ytDlpVersion, '2026.05.01');
    assert.equal(updated.ffmpegAvailable, true);
    assert.equal(probeCalls, 2); // Health requests never spawned new subprocesses
  } finally {
    stopChecks();
    resolveProbes();
    await srv.close();
  }
});

test('GET /api/health remains fast when yt-dlp is unavailable', async () => {
  const service = createYtDlpService({
    runBinary: async (bin) => {
      if (bin.includes('yt-dlp')) {
        throw new ExtractionError('Video extraction engine (yt-dlp) is not available on this server.', 503, 'ENGINE_UNAVAILABLE');
      }
      return { stdout: 'ffmpeg version 7.0\n', stderr: '' };
    },
  });

  await service.checkAvailability();
  const srv = await startTestServer(service);

  try {
    const start = Date.now();
    const res = await fetch(`${srv.baseUrl}/api/health`);
    const elapsedMs = Date.now() - start;

    assert.equal(res.status, 200);
    assert.ok(elapsedMs < 250, `Expected fast response, took ${elapsedMs}ms`);
    const data = await res.json();
    assert.equal(data.status, 'ok');
    assert.equal(data.ytDlpAvailable, false);
    assert.equal(data.ytDlpVersion, null);
    assert.equal(data.ffmpegAvailable, true);
  } finally {
    await srv.close();
  }
});

test('GET /api/health remains fast when FFmpeg is unavailable', async () => {
  const service = createYtDlpService({
    runBinary: async (bin) => {
      if (bin.includes('ffmpeg')) {
        throw new ExtractionError('Media processing engine (FFmpeg) is not available on this server.', 503, 'ENGINE_UNAVAILABLE');
      }
      return { stdout: '2026.05.01\n', stderr: '' };
    },
  });

  await service.checkAvailability();
  const srv = await startTestServer(service);

  try {
    const start = Date.now();
    const res = await fetch(`${srv.baseUrl}/api/health`);
    const elapsedMs = Date.now() - start;

    assert.equal(res.status, 200);
    assert.ok(elapsedMs < 250, `Expected fast response, took ${elapsedMs}ms`);
    const data = await res.json();
    assert.equal(data.status, 'ok');
    assert.equal(data.ytDlpAvailable, true);
    assert.equal(data.ytDlpVersion, '2026.05.01');
    assert.equal(data.ffmpegAvailable, false);
  } finally {
    await srv.close();
  }
});

test('Concurrent /api/health and overlapping checkAvailability calls do not trigger duplicate subprocess executions', async () => {
  let probeCalls = 0;
  const service = createYtDlpService({
    runBinary: async (bin) => {
      probeCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return { stdout: bin.includes('yt-dlp') ? '2026.05.01\n' : 'ffmpeg version 7.0\n', stderr: '' };
    },
  });

  // Fire 5 overlapping background checks simultaneously — should coalesce into 1 yt-dlp + 1 ffmpeg call
  const checks = Promise.all([
    service.checkAvailability(),
    service.checkAvailability(),
    service.checkAvailability(),
    service.checkAvailability(),
    service.checkAvailability(),
  ]);

  const srv = await startTestServer(service);
  try {
    // Fire 10 concurrent /api/health requests while check is in flight
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => fetch(`${srv.baseUrl}/api/health`)),
    );
    for (const res of responses) {
      assert.equal(res.status, 200);
    }

    const results = await checks;
    assert.equal(results.length, 5);
    assert.equal(results[0].ytDlpAvailable, true);
    assert.equal(results[0].ffmpegAvailable, true);
    assert.equal(probeCalls, 2); // Exactly 1 yt-dlp probe + 1 ffmpeg probe total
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

test('POST /api/extract and POST /api/download return 503 ENGINE_UNAVAILABLE when engines are missing', async () => {
  const srv = await startTestServer({
    async extractMetadata() {
      throw new ExtractionError(
        'Video extraction engine (yt-dlp) is not available on this server.',
        503,
        'ENGINE_UNAVAILABLE',
      );
    },
    async downloadToTempFile() {
      throw new ExtractionError(
        'Media processing engine (FFmpeg) is not available on this server.',
        503,
        'ENGINE_UNAVAILABLE',
      );
    },
  });

  try {
    const extractRes = await fetch(`${srv.baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.tiktok.com/@creator/video/999' }),
    });
    assert.equal(extractRes.status, 503);
    const extractBody = await extractRes.json();
    assert.equal(extractBody.code, 'ENGINE_UNAVAILABLE');
    assert.equal('stack' in extractBody, false);

    const downloadRes = await fetch(`${srv.baseUrl}/api/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.instagram.com/reel/Cxyz123/', formatId: 'best' }),
    });
    assert.equal(downloadRes.status, 503);
    const downloadBody = await downloadRes.json();
    assert.equal(downloadBody.code, 'ENGINE_UNAVAILABLE');
    assert.equal('stack' in downloadBody, false);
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
