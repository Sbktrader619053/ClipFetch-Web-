const { Transform } = require('stream');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');
const {
  validateVideoUrl,
  validateFormatId,
  resolveAndValidatePublicHost,
} = require('./utils/urlValidator');
const { ExtractionError, createYtDlpService } = require('./services/ytDlpService');
const { createApiRateLimiter } = require('./middleware/rateLimiter');
const { createDownloadConcurrencyGuard } = require('./middleware/downloadConcurrency');

const LOCAL_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

function buildAllowedOriginSet(appConfig, logger) {
  const isProduction = appConfig.nodeEnv === 'production';
  const rawOrigins = Array.isArray(appConfig.allowedOrigins) ? appConfig.allowedOrigins : [];

  const validOrigins = new Set();
  for (const raw of rawOrigins) {
    const candidate = String(raw || '').trim().replace(/\/+$/, '');
    if (!candidate || candidate === '*') continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.origin !== candidate) continue;
      if (isProduction && parsed.protocol !== 'https:') continue;
      if (!isProduction && parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      validOrigins.add(candidate);
    } catch {
      // Ignore malformed origin entries
    }
  }

  if (isProduction) {
    if (validOrigins.size === 0 && logger && typeof logger.warn === 'function') {
      logger.warn(
        '[ClipFetch] CORS_ORIGIN is missing or invalid in production; failing closed for all browser origins.',
      );
    }
    return validOrigins;
  }

  if (validOrigins.size > 0) {
    return validOrigins;
  }

  // Non-production fallback allows local development servers only (never wildcard)
  return new Set(LOCAL_DEV_ORIGINS);
}

function createByteLimitStream(maxBytes) {
  let transferred = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      transferred += chunk.length;
      if (transferred > maxBytes) {
        const err = new ExtractionError('Video exceeds the maximum download size limit.', 413, 'FILE_TOO_LARGE');
        return callback(err);
      }
      return callback(null, chunk);
    },
  });
}

function createApp(options = {}) {
  const ytDlpService = options.ytDlpService || createYtDlpService();
  const appConfig = { ...config, ...(options.config || {}) };
  const logger = options.logger || console;
  const resolvePublicHost = options.resolvePublicHost || resolveAndValidatePublicHost;
  const downloadConcurrency =
    options.downloadConcurrency ||
    createDownloadConcurrencyGuard({ maxConcurrent: appConfig.maxConcurrentDownloads });
  const allowedOriginSet = buildAllowedOriginSet(appConfig, logger);
  const startedAt = Date.now();

  const app = express();

  app.disable('x-powered-by');

  // Render runs behind a reverse proxy; trust the first proxy for accurate rate-limit IPs
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      referrerPolicy: { policy: 'no-referrer' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );

  // Strict origin-aware CORS policy:
  // - Production: fails closed if CORS_ORIGIN is missing/wildcard/non-HTTPS; allows only exact HTTPS matches
  // - Non-production: allows configured origins or local dev origins (never wildcard)
  // - Requests without an Origin header (e.g. Render health checks, curl) are permitted without CORS reflection
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);

        const normalizedOrigin = String(origin).trim().replace(/\/+$/, '');
        if (allowedOriginSet.has(normalizedOrigin)) {
          return callback(null, true);
        }

        return callback(new ExtractionError('Origin not permitted by CORS policy.', 403, 'CORS_DENIED'));
      },
      credentials: false,
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Accept'],
      exposedHeaders: ['Content-Disposition', 'Content-Length'],
      maxAge: 600,
      optionsSuccessStatus: 204,
    }),
  );

  app.use(express.json({ limit: '16kb', strict: true }));

  const apiLimiter = createApiRateLimiter({
    windowMs: appConfig.rateLimitWindowMs,
    max: appConfig.rateLimitMaxRequests,
  });

  const downloadLimiter = createApiRateLimiter({
    windowMs: appConfig.rateLimitWindowMs,
    max: appConfig.downloadRateLimitMaxRequests,
  });

  // Root info response for simple browser checks on Render URL
  app.get('/', (_req, res) => {
    res.json({
      service: 'ClipFetch API',
      status: 'running',
      endpoints: {
        health: 'GET /api/health',
        extract: 'POST /api/extract',
        download: 'POST /api/download',
      },
    });
  });

  // Health check route used by Render and Frontend status indicator
  // Responds immediately from cached state with zero subprocess execution in the request path
  app.get('/api/health', (_req, res) => {
    const engine =
      typeof ytDlpService.getCachedAvailability === 'function'
        ? ytDlpService.getCachedAvailability()
        : {
            ytDlpAvailable: false,
            ytDlpVersion: null,
            ffmpegAvailable: false,
            checked: false,
            lastCheckedAt: null,
          };

    res.status(200).json({
      status: 'ok',
      service: 'clipfetch-api',
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      ytDlpAvailable: Boolean(engine.ytDlpAvailable),
      ytDlpVersion: engine.ytDlpVersion ?? null,
      ffmpegAvailable: Boolean(engine.ffmpegAvailable),
      maxFileSizeMb: appConfig.maxFileSizeMb,
      supportedPlatforms: ['TikTok', 'Facebook', 'Instagram'],
      timestamp: new Date().toISOString(),
    });
  });

  // Extract metadata and available video formats safely via yt-dlp
  app.post('/api/extract', apiLimiter, async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Invalid JSON request payload.', code: 'BAD_JSON' });
    }

    const validation = validateVideoUrl(req.body.url);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error, code: 'INVALID_URL' });
    }

    const dnsCheck = await resolvePublicHost(validation.hostname);
    if (!dnsCheck.valid) {
      return res.status(403).json({
        error: dnsCheck.error || 'Destination resolved to a restricted or non-public network address.',
        code: 'SSRF_BLOCKED',
      });
    }

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const metadata = await ytDlpService.extractMetadata(
        validation.url,
        validation.platform,
        abortController.signal,
      );
      return res.status(200).json(metadata);
    } catch (err) {
      return next(err);
    }
  });

  // Download selected video quality into isolated ephemeral temp file, stream securely, and clean up
  app.post('/api/download', apiLimiter, downloadLimiter, async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Invalid JSON request payload.', code: 'BAD_JSON' });
    }

    const urlCheck = validateVideoUrl(req.body.url);
    if (!urlCheck.valid) {
      return res.status(400).json({ error: urlCheck.error, code: 'INVALID_URL' });
    }

    const formatCheck = validateFormatId(req.body.formatId);
    if (!formatCheck.valid) {
      return res.status(400).json({ error: formatCheck.error, code: 'INVALID_FORMAT' });
    }

    const dnsCheck = await resolvePublicHost(urlCheck.hostname);
    if (!dnsCheck.valid) {
      return res.status(403).json({
        error: dnsCheck.error || 'Destination resolved to a restricted or non-public network address.',
        code: 'SSRF_BLOCKED',
      });
    }

    // Enforce per-instance max simultaneous downloads (default: 2)
    const slot = downloadConcurrency.tryAcquire();
    if (!slot.acquired) {
      res.setHeader('Retry-After', '10');
      return res.status(503).json({
        error: 'The server is currently handling the maximum number of downloads. Please try again in a few seconds.',
        code: 'SERVER_BUSY',
      });
    }

    const suggestedTitle =
      typeof req.body.title === 'string'
        ? req.body.title.replace(/[\r\n\0]/g, '').slice(0, 120)
        : '';

    const abortController = new AbortController();
    let job = null;
    let fileStream = null;
    let limiterStream = null;
    let streamingStarted = false;
    let cleanedUp = false;

    const releaseAndCleanup = async () => {
      if (!cleanedUp) {
        cleanedUp = true;
        if (job && typeof job.cleanup === 'function') {
          try {
            await job.cleanup();
          } catch {
            // Non-fatal cleanup error
          }
        }
      }
      slot.release();
    };

    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
      if (streamingStarted) {
        if (fileStream && !fileStream.destroyed) {
          fileStream.destroy();
        }
        if (limiterStream && !limiterStream.destroyed) {
          limiterStream.destroy();
        }
        void releaseAndCleanup();
      }
    });

    try {
      job = await ytDlpService.downloadToTempFile(
        urlCheck.url,
        formatCheck.formatId,
        suggestedTitle,
        abortController.signal,
      );

      const maxBytes = appConfig.maxFileSizeMb * 1024 * 1024;
      if (!Number.isFinite(job.fileSize) || job.fileSize <= 0) {
        throw new ExtractionError('Downloaded video file was empty.', 502, 'EMPTY_DOWNLOAD');
      }
      if (job.fileSize > maxBytes) {
        throw new ExtractionError(`Video exceeds the ${appConfig.maxFileSizeMb} MB limit.`, 413, 'FILE_TOO_LARGE');
      }

      if (abortController.signal.aborted || res.destroyed) {
        await releaseAndCleanup();
        return undefined;
      }

      res.setHeader('Content-Type', job.contentType);
      res.setHeader('Content-Length', String(job.fileSize));
      res.setHeader('Content-Disposition', `attachment; filename="${job.fileName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');

      fileStream = job.createReadStream();
      limiterStream = createByteLimitStream(Math.min(maxBytes, job.fileSize));
      streamingStarted = true;

      const handleStreamFailure = async (streamErr) => {
        if (fileStream && !fileStream.destroyed) fileStream.destroy();
        if (limiterStream && !limiterStream.destroyed) limiterStream.destroy();
        await releaseAndCleanup();
        if (!res.headersSent) {
          if (streamErr instanceof ExtractionError) {
            res.status(streamErr.statusCode).json({ error: streamErr.message, code: streamErr.code });
          } else {
            res.status(500).json({ error: 'Error streaming video file.', code: 'STREAM_ERROR' });
          }
        } else {
          res.destroy();
        }
      };

      fileStream.on('error', handleStreamFailure);
      limiterStream.on('error', handleStreamFailure);
      res.on('finish', () => {
        void releaseAndCleanup();
      });

      fileStream.pipe(limiterStream).pipe(res);
      return undefined;
    } catch (err) {
      await releaseAndCleanup();
      return next(err);
    }
  });

  // 404 handler for unknown routes
  app.use((_req, res) => {
    res.status(404).json({ error: 'Endpoint not found.', code: 'NOT_FOUND' });
  });

  // Central error handler: never leak stack traces or filesystem paths
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err && (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) && !(err instanceof ExtractionError)) {
      return res.status(413).json({ error: 'Request payload is too large.', code: 'PAYLOAD_TOO_LARGE' });
    }

    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'Invalid JSON request payload.', code: 'BAD_JSON' });
    }

    if (err instanceof ExtractionError) {
      return res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
      });
    }

    return res.status(500).json({
      error: 'An unexpected server error occurred. Please try again.',
      code: 'INTERNAL_ERROR',
    });
  });

  return app;
}

module.exports = {
  createApp,
  buildAllowedOriginSet,
  LOCAL_DEV_ORIGINS,
};
