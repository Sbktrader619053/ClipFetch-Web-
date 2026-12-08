const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');
const { isSafeHttpUrl, sanitizeDownloadFilename } = require('../utils/urlValidator');

class ExtractionError extends Error {
  constructor(message, statusCode = 502, code = 'EXTRACTION_FAILED', diagnostic = null) {
    super(message);
    this.name = 'ExtractionError';
    this.statusCode = statusCode;
    this.code = code;
    this.diagnostic = diagnostic;
  }
}

function runBinary(bin, args, options = {}) {
  const { timeoutMs = config.extractTimeoutMs, signal } = options;

  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        shell: false,
      },
      (error, stdout, stderr) => {
        if (error) {
          const diagnostic = {
            errnoCode: typeof error.code === 'string' || typeof error.code === 'number' ? String(error.code) : null,
            signal: error.signal ? String(error.signal) : null,
            killed: Boolean(error.killed),
          };
          if (error.killed || error.signal === 'SIGTERM' || error.code === 'ETIMEDOUT') {
            return reject(
              new ExtractionError(
                'The video extraction timed out. Please try again in a moment.',
                504,
                'TIMEOUT',
                diagnostic,
              ),
            );
          }
          if (error.code === 'ENOENT') {
            return reject(
              new ExtractionError(
                'Video extraction engine (yt-dlp) is not available on this server.',
                503,
                'ENGINE_UNAVAILABLE',
                diagnostic,
              ),
            );
          }

          const rawStderr = String(stderr || error.message || '').toLowerCase();
          if (rawStderr.includes('private') || rawStderr.includes('login') || rawStderr.includes('sign in')) {
            return reject(
              new ExtractionError(
                'This video appears to be private or requires login. ClipFetch only supports publicly accessible videos.',
                403,
                'PRIVATE_CONTENT',
              ),
            );
          }
          if (rawStderr.includes('max-filesize') || rawStderr.includes('file is larger than max-filesize')) {
            return reject(
              new ExtractionError(
                `This video exceeds the ${config.maxFileSizeMb} MB download limit.`,
                413,
                'FILE_TOO_LARGE',
              ),
            );
          }
          if (rawStderr.includes('ffmpeg') && (rawStderr.includes('not installed') || rawStderr.includes('not found'))) {
            return reject(
              new ExtractionError(
                'Media processing engine (FFmpeg) is not available on this server.',
                503,
                'ENGINE_UNAVAILABLE',
              ),
            );
          }
          if (rawStderr.includes('not available') || rawStderr.includes('removed') || rawStderr.includes('404')) {
            return reject(
              new ExtractionError(
                'This video is unavailable or has been removed.',
                404,
                'NOT_FOUND',
              ),
            );
          }

          return reject(
            new ExtractionError(
              'Unable to extract this video right now. Verify the link is public and try again.',
              502,
              'EXTRACTION_FAILED',
              diagnostic,
            ),
          );
        }

        return resolve({ stdout, stderr });
      },
    );

    if (signal) {
      const onAbort = () => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Process already exited
        }
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
        child.once('exit', () => signal.removeEventListener('abort', onAbort));
      }
    }
  });
}

function normalizeFormats(info) {
  const rawFormats = Array.isArray(info.formats) ? info.formats : [];
  const candidates = [];

  for (const fmt of rawFormats) {
    if (!fmt || !fmt.format_id) continue;
    const hasVideo = fmt.vcodec && fmt.vcodec !== 'none';
    if (!hasVideo) continue;

    const hasAudio = fmt.acodec && fmt.acodec !== 'none';
    const height = Number(fmt.height) || 0;
    const width = Number(fmt.width) || 0;
    const ext = String(fmt.ext || 'mp4').toLowerCase();
    const fileSizeBytes = Number(fmt.filesize || fmt.filesize_approx || 0) || null;

    // Skip formats known to exceed server size limit
    if (fileSizeBytes && fileSizeBytes > config.maxFileSizeMb * 1024 * 1024) {
      continue;
    }

    const qualityTag = height > 0 ? `${height}p` : fmt.format_note ? String(fmt.format_note) : 'Standard';
    const resolution = width > 0 && height > 0 ? `${width}x${height}` : qualityTag;

    candidates.push({
      formatId: String(fmt.format_id),
      label: `${qualityTag} ${ext.toUpperCase()}`,
      ext,
      resolution,
      height,
      hasAudio,
      fileSizeBytes,
      requiresMerge: !hasAudio,
    });
  }

  // Prefer combined (video+audio) MP4 formats first, then highest resolution
  candidates.sort((a, b) => {
    if (a.hasAudio !== b.hasAudio) return a.hasAudio ? -1 : 1;
    if (a.height !== b.height) return b.height - a.height;
    return (a.ext === 'mp4' ? 0 : 1) - (b.ext === 'mp4' ? 0 : 1);
  });

  const seenKeys = new Set();
  const deduped = [];

  for (const item of candidates) {
    const key = `${item.resolution}-${item.ext}-${item.hasAudio}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    deduped.push({
      formatId: item.formatId,
      label: item.label,
      ext: item.ext,
      resolution: item.resolution,
      fileSizeBytes: item.fileSizeBytes,
      hasAudio: item.hasAudio,
      requiresMerge: item.requiresMerge,
    });

    if (deduped.length >= 6) break;
  }

  if (deduped.length === 0) {
    deduped.push({
      formatId: 'best',
      label: 'Best MP4',
      ext: 'mp4',
      resolution: info.width && info.height ? `${info.width}x${info.height}` : 'Auto',
      fileSizeBytes: Number(info.filesize || info.filesize_approx || 0) || null,
      hasAudio: true,
      requiresMerge: false,
    });
  }

  return deduped;
}

async function ensureTempBaseDir() {
  await fsp.mkdir(config.tempBaseDir, { recursive: true });
}

async function cleanupStaleTempDirs(maxAgeMs = 15 * 60 * 1000) {
  try {
    await ensureTempBaseDir();
    const entries = await fsp.readdir(config.tempBaseDir, { withFileTypes: true });
    const now = Date.now();
    await Promise.all(
      entries.map(async (entry) => {
        const fullPath = path.resolve(config.tempBaseDir, entry.name);
        if (!fullPath.startsWith(config.tempBaseDir + path.sep)) return;
        try {
          const stat = await fsp.stat(fullPath);
          if (now - stat.mtimeMs > maxAgeMs) {
            await fsp.rm(fullPath, { recursive: true, force: true });
          }
        } catch {
          // Ignore already-deleted entry
        }
      }),
    );
  } catch {
    // Non-fatal cleanup error
  }
}

function getContentTypeForExt(ext) {
  switch (String(ext || 'mp4').toLowerCase()) {
    case 'webm':
      return 'video/webm';
    case 'mov':
      return 'video/quicktime';
    case 'mkv':
      return 'video/x-matroska';
    case 'mp4':
    default:
      return 'video/mp4';
  }
}

function createYtDlpService(serviceOptions = {}) {
  const probeRunner = serviceOptions.runBinary || runBinary;
  const probeTimeoutMs = serviceOptions.probeTimeoutMs ?? config.engineProbeTimeoutMs;
  const defaultRefreshIntervalMs = serviceOptions.refreshIntervalMs ?? 5 * 60 * 1000;
  const retryDelayMs = serviceOptions.retryDelayMs ?? 15 * 1000;
  const maxStartupRetries = serviceOptions.maxStartupRetries ?? 3;
  const logger = serviceOptions.logger || console;

  // Never report engines as available before a real background probe succeeds
  let cachedAvailability = {
    ytDlpAvailable: false,
    ytDlpVersion: null,
    ffmpegAvailable: false,
    checked: false,
    lastCheckedAt: null,
  };

  let inFlightCheck = null;
  let refreshTimer = null;
  let retryTimer = null;
  let startupRetryCount = 0;
  let backgroundStarted = false;
  let stopped = false;

  function logSanitizedProbeFailure(engineName, err) {
    const code = err && typeof err.code === 'string' ? err.code : 'PROBE_FAILED';
    const errnoCode = err && err.diagnostic && err.diagnostic.errnoCode ? err.diagnostic.errnoCode : null;
    const signal = err && err.diagnostic && err.diagnostic.signal ? err.diagnostic.signal : null;
    if (logger && typeof logger.warn === 'function') {
      logger.warn('[ClipFetch] Engine probe failed', {
        engine: engineName,
        code,
        errnoCode,
        signal,
        timeoutMs: probeTimeoutMs,
      });
    }
  }

  async function probeYtDlp() {
    try {
      const { stdout } = await probeRunner(config.ytDlpBin, ['--version'], { timeoutMs: probeTimeoutMs });
      return {
        ytDlpAvailable: true,
        ytDlpVersion: String(stdout || '').trim() || null,
      };
    } catch (err) {
      logSanitizedProbeFailure('yt-dlp', err);
      return {
        ytDlpAvailable: false,
        ytDlpVersion: null,
      };
    }
  }

  async function probeFfmpeg() {
    try {
      await probeRunner(config.ffmpegBin, ['-version'], { timeoutMs: probeTimeoutMs });
      return { ffmpegAvailable: true };
    } catch (err) {
      logSanitizedProbeFailure('ffmpeg', err);
      return { ffmpegAvailable: false };
    }
  }

  function checkAvailability() {
    if (inFlightCheck) {
      return inFlightCheck;
    }

    inFlightCheck = Promise.all([probeYtDlp(), probeFfmpeg()])
      .then(([ytDlpResult, ffmpegResult]) => {
        cachedAvailability = {
          ytDlpAvailable: ytDlpResult.ytDlpAvailable,
          ytDlpVersion: ytDlpResult.ytDlpVersion,
          ffmpegAvailable: ffmpegResult.ffmpegAvailable,
          checked: true,
          lastCheckedAt: new Date().toISOString(),
        };
        return { ...cachedAvailability };
      })
      .finally(() => {
        inFlightCheck = null;
      });

    return inFlightCheck;
  }

  function getCachedAvailability() {
    return { ...cachedAvailability };
  }

  function scheduleStartupRetryIfNeeded(result) {
    if (stopped || result.ytDlpAvailable || retryTimer || startupRetryCount >= maxStartupRetries) {
      return;
    }

    startupRetryCount += 1;
    // Bounded 15s -> 30s backoff when default retryDelayMs is 15000ms
    const backoffMs = Math.min(retryDelayMs * 2, retryDelayMs * startupRetryCount);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (stopped) return;
      void checkAvailability().then((nextResult) => {
        scheduleStartupRetryIfNeeded(nextResult);
      });
    }, backoffMs);

    if (typeof retryTimer.unref === 'function') {
      retryTimer.unref();
    }
  }

  function stopBackgroundHealthChecks() {
    stopped = true;
    backgroundStarted = false;
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function startBackgroundHealthChecks(intervalMs = defaultRefreshIntervalMs) {
    if (backgroundStarted) {
      return stopBackgroundHealthChecks;
    }

    stopped = false;
    backgroundStarted = true;
    startupRetryCount = 0;

    // Trigger initial asynchronous probe without blocking HTTP startup or /api/health
    void checkAvailability().then((result) => {
      scheduleStartupRetryIfNeeded(result);
    });

    if (!refreshTimer && intervalMs > 0) {
      refreshTimer = setInterval(() => {
        void checkAvailability();
      }, intervalMs);
      if (typeof refreshTimer.unref === 'function') {
        refreshTimer.unref();
      }
    }

    return stopBackgroundHealthChecks;
  }

  return {
    checkAvailability,
    getCachedAvailability,
    startBackgroundHealthChecks,

    async extractMetadata(validatedUrl, platform, signal) {
      const args = [
        '--dump-single-json',
        '--no-playlist',
        '--no-warnings',
        '--no-call-home',
        '--socket-timeout',
        '15',
        '--',
        validatedUrl,
      ];

      const { stdout } = await runBinary(config.ytDlpBin, args, {
        timeoutMs: config.extractTimeoutMs,
        signal,
      });

      let info;
      try {
        info = JSON.parse(stdout);
      } catch {
        throw new ExtractionError(
          'Received an unexpected response while inspecting the video.',
          502,
          'PARSE_ERROR',
        );
      }

      const formats = normalizeFormats(info);

      return {
        platform,
        sourceUrl: validatedUrl,
        title: String(info.title || `${platform} Video`).trim().slice(0, 160),
        uploader: info.uploader ? String(info.uploader).trim().slice(0, 80) : null,
        thumbnail: isSafeHttpUrl(info.thumbnail) ? info.thumbnail : null,
        durationSeconds: Number.isFinite(Number(info.duration))
          ? Math.max(0, Math.round(Number(info.duration)))
          : null,
        formats,
      };
    },

    async downloadToTempFile(validatedUrl, formatId, suggestedTitle, signal) {
      await ensureTempBaseDir();
      const jobId = crypto.randomUUID();
      const jobDir = path.resolve(config.tempBaseDir, jobId);

      // Strict path confinement check
      if (!jobDir.startsWith(config.tempBaseDir + path.sep)) {
        throw new ExtractionError('Invalid temporary workspace path.', 500, 'INTERNAL_ERROR');
      }

      await fsp.mkdir(jobDir, { recursive: true });

      const cleanup = async () => {
        try {
          await fsp.rm(jobDir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors
        }
      };

      try {
        const outputTemplate = path.join(jobDir, 'video.%(ext)s');
        const formatSelector =
          !formatId || formatId === 'best'
            ? 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best'
            : `${formatId}+bestaudio[ext=m4a]/${formatId}/best[ext=mp4]/best`;

        const args = [
          '--no-playlist',
          '--no-warnings',
          '--no-call-home',
          '--restrict-filenames',
          '--socket-timeout',
          '15',
          '--max-filesize',
          `${config.maxFileSizeMb}M`,
          '--format',
          formatSelector,
          '--merge-output-format',
          'mp4',
          '--output',
          outputTemplate,
          '--',
          validatedUrl,
        ];

        await runBinary(config.ytDlpBin, args, {
          timeoutMs: config.downloadTimeoutMs,
          signal,
        });

        const files = await fsp.readdir(jobDir);
        const mediaFile = files.find((name) => !name.endsWith('.part') && !name.endsWith('.ytdl'));
        if (!mediaFile) {
          throw new ExtractionError(
            'Download could not be completed for the selected format.',
            502,
            'EMPTY_DOWNLOAD',
          );
        }

        const resolvedFile = path.resolve(jobDir, mediaFile);
        if (!resolvedFile.startsWith(jobDir + path.sep)) {
          throw new ExtractionError('Invalid output file path.', 500, 'INTERNAL_ERROR');
        }

        const stat = await fsp.stat(resolvedFile);
        const maxBytes = config.maxFileSizeMb * 1024 * 1024;
        if (stat.size <= 0) {
          throw new ExtractionError('Downloaded video file was empty.', 502, 'EMPTY_DOWNLOAD');
        }
        if (stat.size > maxBytes) {
          throw new ExtractionError(
            `Video exceeds the ${config.maxFileSizeMb} MB limit.`,
            413,
            'FILE_TOO_LARGE',
          );
        }

        const ext = path.extname(mediaFile).replace(/^\./, '') || 'mp4';
        const downloadName = sanitizeDownloadFilename(suggestedTitle || 'clipfetch_video', ext);

        return {
          filePath: resolvedFile,
          fileSize: stat.size,
          fileName: downloadName,
          contentType: getContentTypeForExt(ext),
          createReadStream: () => fs.createReadStream(resolvedFile),
          cleanup,
        };
      } catch (err) {
        await cleanup();
        throw err;
      }
    },
  };
}

module.exports = {
  ExtractionError,
  createYtDlpService,
  cleanupStaleTempDirs,
};
