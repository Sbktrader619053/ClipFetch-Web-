const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createApp } = require('../src/app');
const config = require('../src/config');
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

  const defaultResolvePublicHost = async (hostname) => ({
    valid: true,
    hostname,
    addresses: [{ address: '93.184.216.34', family: 4 }],
  });

  const app = createApp({
    ytDlpService: defaultService,
    config: configOverrides,
    resolvePublicHost: configOverrides.resolvePublicHost || defaultResolvePublicHost,
  });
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

test('Slow yt-dlp startup (>5s) succeeds under 15000ms probe timeout while /api/health stays immediate', async () => {
  assert.equal(config.engineProbeTimeoutMs, 15000);

  let observedTimeoutMs = null;
  const service = createYtDlpService({
    logger: { warn: () => {} },
    runBinary: async (bin, _args, options) => {
      if (bin.includes('yt-dlp')) {
        observedTimeoutMs = options.timeoutMs;
        // Simulate a 5.2s cold-start Python zipapp execution (> old 5000ms timeout)
        await new Promise((r) => setTimeout(r, 5200));
        return { stdout: '2026.06.01\n', stderr: '' };
      }
      return { stdout: 'ffmpeg version 7.0\n', stderr: '' };
    },
  });

  const stopChecks = service.startBackgroundHealthChecks(0);
  const srv = await startTestServer(service);

  try {
    // Health endpoint responds immediately while slow 5.2s yt-dlp startup is still running
    const start = Date.now();
    const resEarly = await fetch(`${srv.baseUrl}/api/health`);
    const elapsedMs = Date.now() - start;

    assert.equal(resEarly.status, 200);
    assert.ok(elapsedMs < 250, `Expected immediate /api/health, took ${elapsedMs}ms`);
    const earlyData = await resEarly.json();
    assert.equal(earlyData.status, 'ok');
    assert.equal(earlyData.ytDlpAvailable, false);

    // Wait for the 5.2s background probe to complete under the 15s timeout
    const finalStatus = await service.checkAvailability();
    assert.equal(observedTimeoutMs, 15000);
    assert.equal(finalStatus.ytDlpAvailable, true);
    assert.equal(finalStatus.ytDlpVersion, '2026.06.01');
    assert.equal(finalStatus.ffmpegAvailable, true);

    const resAfter = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(resAfter.status, 200);
    const afterData = await resAfter.json();
    assert.equal(afterData.ytDlpAvailable, true);
    assert.equal(afterData.ytDlpVersion, '2026.06.01');
  } finally {
    stopChecks();
    await srv.close();
  }
});

test('Failed probes log sanitized diagnostics without exposing paths or secrets', async () => {
  const loggedWarnings = [];
  const service = createYtDlpService({
    probeTimeoutMs: 15000,
    logger: {
      warn(message, meta) {
        loggedWarnings.push({ message, meta });
      },
    },
    runBinary: async (bin) => {
      if (bin.includes('yt-dlp')) {
        throw new ExtractionError(
          'The video extraction timed out. Please try again in a moment.',
          504,
          'TIMEOUT',
          { errnoCode: 'ETIMEDOUT', signal: 'SIGTERM', killed: true },
        );
      }
      throw new ExtractionError(
        'Media processing engine (FFmpeg) is not available on this server.',
        503,
        'ENGINE_UNAVAILABLE',
        { errnoCode: 'ENOENT', signal: null, killed: false },
      );
    },
  });

  const result = await service.checkAvailability();
  assert.equal(result.ytDlpAvailable, false);
  assert.equal(result.ffmpegAvailable, false);
  assert.equal(loggedWarnings.length, 2);

  const ytLog = loggedWarnings.find((w) => w.meta.engine === 'yt-dlp');
  const ffLog = loggedWarnings.find((w) => w.meta.engine === 'ffmpeg');
  assert.ok(ytLog);
  assert.ok(ffLog);
  assert.equal(ytLog.meta.code, 'TIMEOUT');
  assert.equal(ytLog.meta.errnoCode, 'ETIMEDOUT');
  assert.equal(ytLog.meta.signal, 'SIGTERM');
  assert.equal(ytLog.meta.timeoutMs, 15000);
  assert.equal(ffLog.meta.code, 'ENGINE_UNAVAILABLE');
  assert.equal(ffLog.meta.errnoCode, 'ENOENT');

  // Ensure no stack traces or filesystem paths appear in logged metadata
  const serialized = JSON.stringify(loggedWarnings);
  assert.equal(serialized.includes('/usr/local/bin'), false);
  assert.equal(serialized.includes('stack'), false);
});

test('Bounded startup retry recovers yt-dlp, caps persistent failures, prevents overlapping timers, and keeps /api/health immediate', async () => {
  // Part A: Recovers on retry #2 and stops further retries
  let recoveryAttempts = 0;
  const recoveringService = createYtDlpService({
    retryDelayMs: 25,
    maxStartupRetries: 3,
    logger: { warn: () => {} },
    runBinary: async (bin) => {
      if (bin.includes('yt-dlp')) {
        recoveryAttempts += 1;
        if (recoveryAttempts < 3) {
          throw new ExtractionError('Timed out', 504, 'TIMEOUT', { errnoCode: 'ETIMEDOUT', signal: 'SIGTERM', killed: true });
        }
        return { stdout: '2026.07.01\n', stderr: '' };
      }
      return { stdout: 'ffmpeg version 7.0\n', stderr: '' };
    },
  });

  // Calling startBackgroundHealthChecks twice must not schedule overlapping timers/probes
  const stopA1 = recoveringService.startBackgroundHealthChecks(0);
  const stopA2 = recoveringService.startBackgroundHealthChecks(0);
  assert.equal(stopA1, stopA2);

  const srv = await startTestServer(recoveringService);
  try {
    // Immediate /api/health response during active retry cycle
    const start = Date.now();
    const resMid = await fetch(`${srv.baseUrl}/api/health`);
    const elapsedMs = Date.now() - start;
    assert.equal(resMid.status, 200);
    assert.ok(elapsedMs < 250, `Expected immediate /api/health during retries, took ${elapsedMs}ms`);

    // Wait for initial + 2 retries (25ms + 50ms) to complete
    await new Promise((r) => setTimeout(r, 150));

    const resRecovered = await fetch(`${srv.baseUrl}/api/health`);
    const recoveredData = await resRecovered.json();
    assert.equal(recoveredData.ytDlpAvailable, true);
    assert.equal(recoveredData.ytDlpVersion, '2026.07.01');
    assert.equal(recoveryAttempts, 3);
  } finally {
    stopA1();
    await srv.close();
  }

  // Part B: Persistent failure stops strictly after 1 initial attempt + maxStartupRetries (2) = 3 total
  let persistentAttempts = 0;
  const failingService = createYtDlpService({
    retryDelayMs: 20,
    maxStartupRetries: 2,
    logger: { warn: () => {} },
    runBinary: async (bin) => {
      if (bin.includes('yt-dlp')) {
        persistentAttempts += 1;
        throw new ExtractionError('Unavailable', 503, 'ENGINE_UNAVAILABLE', { errnoCode: 'ENOENT', signal: null, killed: false });
      }
      return { stdout: 'ffmpeg version 7.0\n', stderr: '' };
    },
  });

  const stopB = failingService.startBackgroundHealthChecks(0);
  try {
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(persistentAttempts, 3); // 1 initial + 2 bounded retries
    assert.equal(failingService.getCachedAvailability().ytDlpAvailable, false);
  } finally {
    stopB();
  }
});

test('Missing executable triggers real ENOENT handling with sanitized diagnostics and immediate /api/health', async () => {
  const originalBin = config.ytDlpBin;
  const warnings = [];
  config.ytDlpBin = 'clipfetch-nonexistent-yt-dlp-binary';

  try {
      const service = createYtDlpService({
      probeTimeoutMs: 15000,
      resolvePublicHost: async (hostname) => ({
        valid: true,
        hostname,
        addresses: [{ address: '93.184.216.34', family: 4 }],
      }),
      logger: {
        warn(message, meta) {
          warnings.push({ message, meta });
        },
      },
    });

    try {
      const status = await service.checkAvailability();
      assert.equal(status.ytDlpAvailable, false);
      assert.equal(status.ytDlpVersion, null);

      const ytWarning = warnings.find((w) => w.meta.engine === 'yt-dlp');
      assert.ok(ytWarning);
      assert.equal(ytWarning.meta.code, 'ENGINE_UNAVAILABLE');
      assert.equal(ytWarning.meta.errnoCode, 'ENOENT');

      const srv = await startTestServer(service);
      try {
        const start = Date.now();
        const healthRes = await fetch(`${srv.baseUrl}/api/health`);
        const elapsedMs = Date.now() - start;
        assert.equal(healthRes.status, 200);
        assert.ok(elapsedMs < 250);
        const healthData = await healthRes.json();
        assert.equal(healthData.status, 'ok');
        assert.equal(healthData.ytDlpAvailable, false);

        const extractRes = await fetch(`${srv.baseUrl}/api/extract`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: 'https://www.tiktok.com/@creator/video/999' }),
        });
        assert.equal(extractRes.status, 503);
        const extractData = await extractRes.json();
        assert.equal(extractData.code, 'ENGINE_UNAVAILABLE');
        assert.equal(extractData.error.includes('clipfetch-nonexistent'), false);
      } finally {
        await srv.close();
      }
    } finally {
      await service.shutdown();
    }
  } finally {
    config.ytDlpBin = originalBin;
  }
});

