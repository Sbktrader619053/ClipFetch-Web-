const os = require('os');
const path = require('path');

function parsePositiveInt(raw, fallback, min, max) {
  const num = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(num) || num < min) return fallback;
  return Math.min(num, max);
}

function parseAllowedOrigins(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

const config = {
  port: parsePositiveInt(process.env.PORT, 3000, 1, 65535),
  nodeEnv: process.env.NODE_ENV || 'development',
  allowedOrigins: parseAllowedOrigins(process.env.CORS_ORIGIN),
  ytDlpBin: process.env.YTDLP_PATH || 'yt-dlp',
  ffmpegBin: process.env.FFMPEG_PATH || 'ffmpeg',
  maxFileSizeMb: parsePositiveInt(process.env.MAX_FILE_SIZE_MB, 100, 5, 500),
  maxConcurrentDownloads: parsePositiveInt(process.env.MAX_CONCURRENT_DOWNLOADS, 2, 1, 10),
  engineProbeTimeoutMs: parsePositiveInt(process.env.ENGINE_PROBE_TIMEOUT_MS, 15000, 1000, 60000),
  dnsLookupTimeoutMs: parsePositiveInt(process.env.DNS_LOOKUP_TIMEOUT_MS, 5000, 500, 15000),
  extractTimeoutMs: parsePositiveInt(process.env.EXTRACT_TIMEOUT_MS, 30000, 5000, 120000),
  downloadTimeoutMs: parsePositiveInt(process.env.DOWNLOAD_TIMEOUT_MS, 120000, 10000, 300000),
  rateLimitWindowMs: parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60000, 10000, 3600000),
  rateLimitMaxRequests: parsePositiveInt(process.env.RATE_LIMIT_MAX_REQUESTS, 20, 1, 300),
  downloadRateLimitMaxRequests: parsePositiveInt(process.env.DOWNLOAD_RATE_LIMIT_MAX_REQUESTS, 10, 1, 100),
  tempBaseDir: path.resolve(os.tmpdir(), 'clipfetch-downloads'),
};

module.exports = config;
