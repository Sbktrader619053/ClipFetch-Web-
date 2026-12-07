const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');
const { validateVideoUrl, validateFormatId } = require('./utils/urlValidator');
const { ExtractionError, createYtDlpService } = require('./services/ytDlpService');
const { createApiRateLimiter } = require('./middleware/rateLimiter');

function createApp(options = {}) {
  const ytDlpService = options.ytDlpService || createYtDlpService();
  const appConfig = { ...config, ...(options.config || {}) };
  const startedAt = Date.now();

  const app = express();

  // Render runs behind a reverse proxy; trust the first proxy for accurate rate-limit IPs
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // Origin-aware CORS policy: allow configured frontend origins (or public unauthenticated fallback if unset)
  app.use(
    cors({
      origin(origin, callback) {
        // Allow server-to-server health probes or direct requests without an Origin header
        if (!origin) return callback(null, true);

        const normalizedOrigin = origin.replace(/\/+$/, '');
        if (
          appConfig.allowedOrigins.length === 0 ||
          appConfig.allowedOrigins.includes('*') ||
          appConfig.allowedOrigins.includes(normalizedOrigin)
        ) {
          return callback(null, true);
        }

        return callback(new ExtractionError('Origin not permitted by CORS policy.', 403, 'CORS_DENIED'));
      },
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type'],
      exposedHeaders: ['Content-Disposition', 'Content-Length'],
    }),
  );

  app.use(express.json({ limit: '16kb' }));

  const apiLimiter = createApiRateLimiter({
    windowMs: appConfig.rateLimitWindowMs,
    max: appConfig.rateLimitMaxRequests,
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
    const validation = validateVideoUrl(req.body?.url);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error, code: 'INVALID_URL' });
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
  app.post('/api/download', apiLimiter, async (req, res, next) => {
    const urlCheck = validateVideoUrl(req.body?.url);
    if (!urlCheck.valid) {
      return res.status(400).json({ error: urlCheck.error, code: 'INVALID_URL' });
    }

    const formatCheck = validateFormatId(req.body?.formatId);
    if (!formatCheck.valid) {
      return res.status(400).json({ error: formatCheck.error, code: 'INVALID_FORMAT' });
    }

    const suggestedTitle = typeof req.body?.title === 'string' ? req.body.title.slice(0, 120) : '';
    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    let job = null;
    let cleanedUp = false;
    const ensureCleanup = async () => {
      if (cleanedUp || !job) return;
      cleanedUp = true;
      await job.cleanup();
    };

    try {
      job = await ytDlpService.downloadToTempFile(
        urlCheck.url,
        formatCheck.formatId,
        suggestedTitle,
        abortController.signal,
      );

      res.setHeader('Content-Type', job.contentType);
      res.setHeader('Content-Length', String(job.fileSize));
      res.setHeader('Content-Disposition', `attachment; filename="${job.fileName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');

      const stream = job.createReadStream();

      stream.on('error', async () => {
        await ensureCleanup();
        if (!res.headersSent) {
          res.status(500).json({ error: 'Error streaming video file.', code: 'STREAM_ERROR' });
        } else {
          res.end();
        }
      });

      res.on('finish', ensureCleanup);
      res.on('close', () => {
        stream.destroy();
        ensureCleanup();
      });

      stream.pipe(res);
      return undefined;
    } catch (err) {
      await ensureCleanup();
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

module.exports = { createApp };
