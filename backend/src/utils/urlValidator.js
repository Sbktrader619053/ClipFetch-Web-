const net = require('net');

const ALLOWED_HOSTS = new Map([
  // TikTok
  ['tiktok.com', 'TikTok'],
  ['www.tiktok.com', 'TikTok'],
  ['m.tiktok.com', 'TikTok'],
  ['vm.tiktok.com', 'TikTok'],
  ['vt.tiktok.com', 'TikTok'],
  // Facebook
  ['facebook.com', 'Facebook'],
  ['www.facebook.com', 'Facebook'],
  ['m.facebook.com', 'Facebook'],
  ['web.facebook.com', 'Facebook'],
  ['fb.watch', 'Facebook'],
  // Instagram
  ['instagram.com', 'Instagram'],
  ['www.instagram.com', 'Instagram'],
  ['instagr.am', 'Instagram'],
]);

const SAFE_FORMAT_ID_REGEX = /^[a-zA-Z0-9._+-]{1,64}$/;

function isPrivateOrLoopbackHost(hostname) {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  ) {
    return true;
  }

  // Block raw IPv4 / IPv6 literals completely (including 127.0.0.1, 169.254.169.254, RFC1918, ::1)
  const stripped = lower.replace(/^\[|\]$/g, '');
  if (net.isIP(stripped) !== 0) {
    return true;
  }

  return false;
}

function validateVideoUrl(rawInput) {
  if (typeof rawInput !== 'string') {
    return { valid: false, error: 'Please provide a valid video URL.' };
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { valid: false, error: 'Video URL is required.' };
  }

  if (trimmed.length > 2048) {
    return { valid: false, error: 'URL is too long (maximum 2048 characters).' };
  }

  if (/[\r\n\0]/.test(trimmed)) {
    return { valid: false, error: 'URL contains invalid control characters.' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Invalid URL format. Please paste a complete https:// video link.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'Only secure https:// video links are supported.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'URLs containing embedded credentials are not allowed.' };
  }

  if (parsed.port && parsed.port !== '443') {
    return { valid: false, error: 'Custom network ports are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLoopbackHost(host)) {
    return { valid: false, error: 'Private or local network addresses are not allowed.' };
  }

  const platform = ALLOWED_HOSTS.get(host);
  if (!platform) {
    return {
      valid: false,
      error: 'Unsupported platform. ClipFetch currently supports public TikTok, Facebook, and Instagram video links.',
    };
  }

  return {
    valid: true,
    url: parsed.toString(),
    platform,
  };
}

function validateFormatId(rawFormatId) {
  if (rawFormatId === undefined || rawFormatId === null || rawFormatId === '') {
    return { valid: true, formatId: 'best' };
  }

  if (typeof rawFormatId !== 'string') {
    return { valid: false, error: 'Invalid format selection.' };
  }

  const trimmed = rawFormatId.trim();
  if (trimmed === 'best') {
    return { valid: true, formatId: 'best' };
  }

  // Disallow leading dashes so formatId can never be interpreted as a CLI flag
  if (trimmed.startsWith('-') || !SAFE_FORMAT_ID_REGEX.test(trimmed)) {
    return { valid: false, error: 'Invalid quality format identifier.' };
  }

  return { valid: true, formatId: trimmed };
}

function isSafeHttpUrl(candidate) {
  if (typeof candidate !== 'string' || candidate.length > 4096) return false;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (isPrivateOrLoopbackHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

function sanitizeDownloadFilename(rawTitle, ext = 'mp4') {
  const safeBase = String(rawTitle || 'clipfetch_video')
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 64) || 'clipfetch_video';

  const safeExt = String(ext || 'mp4')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 8) || 'mp4';

  return `${safeBase}.${safeExt}`;
}

module.exports = {
  ALLOWED_HOSTS,
  validateVideoUrl,
  validateFormatId,
  isSafeHttpUrl,
  sanitizeDownloadFilename,
};
