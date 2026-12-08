const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const config = require('../config');
const {
  isSafeHttpUrl,
  resolveAndValidatePublicHost,
  sanitizeDownloadFilename,
} = require('../utils/urlValidator');
const { createEgressProxy } = require('../utils/egressProxy');

const MAX_STDOUT_BYTES = 8 * 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;
const SIGKILL_GRACE_MS = 3000;

class ExtractionError extends Error {
  constructor(message, statusCode = 502, code = 'EXTRACTION_FAILED', diagnostic = null) {
    super(message);
    this.name = 'ExtractionError';
    this.statusCode = statusCode;
    this.code = code;
    this.diagnostic = diagnostic;
  }
}

function buildSanitizedChildEnv(proxyUrl = null) {
  const safeEnv = {
    PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: process.env.HOME || '/tmp',
    TMPDIR: config.tempBaseDir,
    LANG: process.env.LANG || 'C.UTF-8',
    PYTHONUNBUFFERED: '1',
  };

  if (process.env.LC_ALL) safeEnv.LC_ALL = process.env.LC_ALL;
  if (process.env.SSL_CERT_FILE) safeEnv.SSL_CERT_FILE = process.env.SSL_CERT_FILE;
  if (process.env.SSL_CERT_DIR) safeEnv.SSL_CERT_DIR = process.env.SSL_CERT_DIR;

  if (proxyUrl) {
    safeEnv.HTTP_PROXY = proxyUrl;
    safeEnv.HTTPS_PROXY = proxyUrl;
    safeEnv.http_proxy = proxyUrl;
    safeEnv.https_proxy = proxyUrl;
    safeEnv.ALL_PROXY = proxyUrl;
    safeEnv.all_proxy = proxyUrl;
    // Explicitly clear NO_PROXY so subprocesses cannot bypass the validating egress proxy
    safeEnv.NO_PROXY = '';
    safeEnv.no_proxy = '';
  }

  return safeEnv;
}

function killProcessTree(child, useProcessGroup) {
  if (!child || child.exitCode !== null || child.killed) {
    return () => {};
  }

  const sendSignal = (sig) => {
    try {
      if (useProcessGroup && typeof child.pid === 'number' && child.pid > 0) {
        process.kill(-child.pid, sig);
        return;
      }
    } catch {
      // Fallback to direct child signal if process group already exited or unsupported
    }
    try {
      child.kill(sig);
    } catch {
      // Process already exited
    }
  };

  sendSignal('SIGTERM');

  const escalationTimer = setTimeout(() => {
    if (child.exitCode === null) {
      sendSignal('SIGKILL');
    }
  }, SIGKILL_GRACE_MS);

  if (typeof escalationTimer.unref === 'function') {
    escalationTimer.unref();
  }

  return () => clearTimeout(escalationTimer);
}

function createProcessRunner() {
  const activeChildren = new Set();

  function runBinary(bin, args, options = {}) {
    const {
      timeoutMs = config.extractTimeoutMs,
      signal,
      proxyUrl = null,
      maxStdoutBytes = MAX_STDOUT_BYTES,
      maxStderrBytes = MAX_STDERR_BYTES,
    } = options;

    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        return reject(new ExtractionError('Request was cancelled.', 499, 'ABORTED'));
      }

      const useProcessGroup = process.platform !== 'win32';
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let stdoutExceeded = false;
      let clearEscalation = () => {};

      const stdoutChunks = [];
      const stderrChunks = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;

      let child;
      try {
        child = spawn(bin, args, {
          shell: false,
          windowsHide: true,
          detached: useProcessGroup,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: buildSanitizedChildEnv(proxyUrl),
        });
      } catch (spawnErr) {
        const errnoCode = spawnErr && spawnErr.code ? String(spawnErr.code) : null;
        if (errnoCode === 'ENOENT') {
          return reject(
            new ExtractionError(
              'Video extraction engine (yt-dlp) is not available on this server.',
              503,
              'ENGINE_UNAVAILABLE',
              { errnoCode: 'ENOENT', signal: null, killed: false },
            ),
          );
        }
        return reject(
          new ExtractionError(
            'Unable to start media processing engine.',
            503,
            'ENGINE_UNAVAILABLE',
            { errnoCode, signal: null, killed: false },
          ),
        );
      }

      const entry = { child, useProcessGroup };
      activeChildren.add(entry);

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        activeChildren.delete(entry);
        clearTimeout(timeoutTimer);
        clearEscalation();
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
        if (err) {
          reject(err);
        } else {
          resolve(value);
        }
      };

      const terminateChild = () => {
        clearEscalation();
        clearEscalation = killProcessTree(child, useProcessGroup);
      };

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        terminateChild();
      }, timeoutMs);
      if (typeof timeoutTimer.unref === 'function') {
        timeoutTimer.unref();
      }

      const onAbort = () => {
        aborted = true;
        terminateChild();
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      if (child.stdout) {
        child.stdout.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          stdoutBytes += buf.length;
          if (stdoutBytes > maxStdoutBytes) {
            stdoutExceeded = true;
            terminateChild();
            return;
          }
          stdoutChunks.push(buf);
        });
      }

      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (stderrBytes < maxStderrBytes) {
            const remaining = maxStderrBytes - stderrBytes;
            stderrChunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf);
            stderrBytes += Math.min(buf.length, remaining);
          }
        });
      }

      child.once('error', (error) => {
        const diagnostic = {
          errnoCode: typeof error.code === 'string' || typeof error.code === 'number' ? String(error.code) : null,
          signal: null,
          killed: false,
        };
        if (error.code === 'ENOENT') {
          return finish(
            new ExtractionError(
              'Video extraction engine (yt-dlp) is not available on this server.',
              503,
              'ENGINE_UNAVAILABLE',
              diagnostic,
            ),
          );
        }
        return finish(
          new ExtractionError(
            'Unable to start media processing engine.',
            503,
            'ENGINE_UNAVAILABLE',
            diagnostic,
          ),
        );
      });

      child.once('close', (exitCode, exitSignal) => {
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        const stderr = Buffer.concat(stderrChunks).toString('utf8');

        if (aborted) {
          return finish(
            new ExtractionError('Request was cancelled.', 499, 'ABORTED', {
              errnoCode: 'ABORTED',
              signal: exitSignal ? String(exitSignal) : 'SIGTERM',
              killed: true,
            }),
          );
        }

        if (timedOut) {
          return finish(
            new ExtractionError(
              'The video extraction timed out. Please try again in a moment.',
              504,
              'TIMEOUT',
              {
                errnoCode: 'ETIMEDOUT',
                signal: exitSignal ? String(exitSignal) : 'SIGTERM',
                killed: true,
              },
            ),
          );
        }

        if (stdoutExceeded) {
          return finish(
            new ExtractionError(
              'The video metadata response exceeded safety limits.',
              502,
              'OUTPUT_LIMIT_EXCEEDED',
              {
                errnoCode: 'MAXBUFFER',
                signal: exitSignal ? String(exitSignal) : 'SIGTERM',
                killed: true,
              },
            ),
          );
        }

        if (exitCode !== 0 || exitSignal) {
          const diagnostic = {
            errnoCode: exitCode !== null ? String(exitCode) : null,
            signal: exitSignal ? String(exitSignal) : null,
            killed: Boolean(exitSignal),
          };

          const rawStderr = stderr.toLowerCase();
          if (
            rawStderr.includes('tunnel connection failed: 403') ||
            rawStderr.includes('plain http egress is blocked') ||
            (rawStderr.includes('proxy') && rawStderr.includes('403'))
          ) {
            return finish(
              new ExtractionError(
                'Blocked an unsafe network redirect or restricted destination.',
                403,
                'SSRF_BLOCKED',
                diagnostic,
              ),
            );
          }
          if (rawStderr.includes('private') || rawStderr.includes('login') || rawStderr.includes('sign in')) {
            return finish(
              new ExtractionError(
                'This video appears to be private or requires login. ClipFetch only supports publicly accessible videos.',
                403,
                'PRIVATE_CONTENT',
              ),
            );
          }
          if (rawStderr.includes('max-filesize') || rawStderr.includes('file is larger than max-filesize')) {
            return finish(
              new ExtractionError(
                `This video exceeds the ${config.maxFileSizeMb} MB download limit.`,
                413,
                'FILE_TOO_LARGE',
              ),
            );
          }
          if (rawStderr.includes('ffmpeg') && (rawStderr.includes('not installed') || rawStderr.includes('not found'))) {
            return finish(
              new ExtractionError(
                'Media processing engine (FFmpeg) is not available on this server.',
                503,
                'ENGINE_UNAVAILABLE',
              ),
            );
          }
          if (rawStderr.includes('not available') || rawStderr.includes('removed') || rawStderr.includes('404')) {
            return finish(
              new ExtractionError(
                'This video is unavailable or has been removed.',
                404,
                'NOT_FOUND',
              ),
            );
          }

          return finish(
            new ExtractionError(
              'Unable to extract this video right now. Verify the link is public and try again.',
              502,
              'EXTRACTION_FAILED',
              diagnostic,
            ),
          );
        }

        return finish(null, { stdout, stderr });
      });
    });
  }

  function terminateAll() {
    for (const entry of activeChildren) {
      killProcessTree(entry.child, entry.useProcessGroup);
    }
  }

  return {
    runBinary,
    terminateAll,
    getActiveCount: () => activeChildren.size,
  };
}

const defaultRunner = createProcessRunner();
const runBinary = defaultRunner.runBinary;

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
  await fsp.mkdir(config.tempBaseDir, { recursive: true, mode: 0o700 });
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
          const stat = await fsp.lstat(fullPath);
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
  const processRunner = createProcessRunner();
  const binaryRunner = serviceOptions.runBinary || processRunner.runBinary;
  const probeTimeoutMs = serviceOptions.probeTimeoutMs ?? config.engineProbeTimeoutMs;
  const defaultRefreshIntervalMs = serviceOptions.refreshIntervalMs ?? 5 * 60 * 1000;
  const retryDelayMs = serviceOptions.retryDelayMs ?? 15 * 1000;
  const maxStartupRetries = serviceOptions.maxStartupRetries ?? 3;
  const logger = serviceOptions.logger || console;
  const useEgressProxy = serviceOptions.useEgressProxy !== false;
  const resolvePublicHost = serviceOptions.resolvePublicHost || resolveAndValidatePublicHost;
  const egressProxy = serviceOptions.egressProxy || (useEgressProxy ? createEgressProxy({ logger }) : null);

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
      const { stdout } = await binaryRunner(config.ytDlpBin, ['--version'], { timeoutMs: probeTimeoutMs });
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
      await binaryRunner(config.ffmpegBin, ['-version'], { timeoutMs: probeTimeoutMs });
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

  async function verifyHostDnsBeforeExecution(validatedUrl) {
    let hostname;
    try {
      hostname = new URL(validatedUrl).hostname;
    } catch {
      throw new ExtractionError('Invalid destination URL.', 400, 'INVALID_URL');
    }

    const dnsCheck = await resolvePublicHost(hostname);
    if (!dnsCheck.valid) {
      throw new ExtractionError(
        dnsCheck.error || 'Destination resolved to a restricted or non-public network address.',
        403,
        'SSRF_BLOCKED',
      );
    }
  }

  async function getActiveProxyUrl() {
    if (!egressProxy) return null;
    try {
      return await egressProxy.ensureStarted();
    } catch {
      // Fail closed if the validating egress proxy cannot be started
      throw new ExtractionError(
        'Secure outbound network protection is temporarily unavailable. Please try again.',
        503,
        'EGRESS_PROXY_UNAVAILABLE',
      );
    }
  }

  async function shutdown() {
    stopBackgroundHealthChecks();
    processRunner.terminateAll();
    if (egressProxy) {
      await egressProxy.close();
    }
  }

  return {
    checkAvailability,
    getCachedAvailability,
    startBackgroundHealthChecks,
    stopBackgroundHealthChecks,
    shutdown,

    async extractMetadata(validatedUrl, platform, signal) {
      await verifyHostDnsBeforeExecution(validatedUrl);
      const proxyUrl = await getActiveProxyUrl();

      const args = [
        '--ignore-config',
        '--dump-single-json',
        '--no-playlist',
        '--no-warnings',
        '--no-call-home',
        '--socket-timeout',
        '15',
      ];
      if (proxyUrl) {
        args.push('--proxy', proxyUrl);
      }
      args.push('--', validatedUrl);

      const { stdout } = await binaryRunner(config.ytDlpBin, args, {
        timeoutMs: config.extractTimeoutMs,
        signal,
        proxyUrl,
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
      await verifyHostDnsBeforeExecution(validatedUrl);
      const proxyUrl = await getActiveProxyUrl();

      await ensureTempBaseDir();
      const jobId = crypto.randomUUID();
      const jobDir = path.resolve(config.tempBaseDir, jobId);

      // Strict path confinement check
      if (!jobDir.startsWith(config.tempBaseDir + path.sep)) {
        throw new ExtractionError('Invalid temporary workspace path.', 500, 'INTERNAL_ERROR');
      }

      await fsp.mkdir(jobDir, { recursive: true, mode: 0o700 });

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
          '--ignore-config',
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
        ];
        if (proxyUrl) {
          args.push('--proxy', proxyUrl);
        }
        args.push('--', validatedUrl);

        await binaryRunner(config.ytDlpBin, args, {
          timeoutMs: config.downloadTimeoutMs,
          signal,
          proxyUrl,
        });

        if (signal && signal.aborted) {
          throw new ExtractionError('Request was cancelled.', 499, 'ABORTED');
        }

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

        // Reject symlinks or non-regular files inside the temp workspace
        const stat = await fsp.lstat(resolvedFile);
        if (!stat.isFile() || stat.isSymbolicLink()) {
          throw new ExtractionError('Invalid downloaded media file.', 502, 'INVALID_OUTPUT');
        }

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
  createProcessRunner,
  createYtDlpService,
  cleanupStaleTempDirs,
  runBinary,
};
