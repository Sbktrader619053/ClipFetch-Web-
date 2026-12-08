const dns = require('dns');
const net = require('net');
const config = require('../config');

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

const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
  '.arpa',
];

function parseIpv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = (value << 8) | octet;
  }
  return value >>> 0;
}

function isPrivateOrReservedIpv4(ip) {
  const num = parseIpv4ToInt(ip);
  if (num === null) return true; // Fail closed on unparseable IPv4

  const a = (num >>> 24) & 0xff;
  const b = (num >>> 16) & 0xff;
  const c = (num >>> 8) & 0xff;

  if (a === 0) return true; // 0.0.0.0/8 (this network / unspecified)
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT / shared internal)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud IMDS)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay anycast)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast

  return false;
}

function expandIpv6ToGroups(rawIp) {
  if (typeof rawIp !== 'string' || rawIp.includes('%')) return null; // Reject zone IDs
  const lower = rawIp.toLowerCase();

  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) to two hex groups
  let normalized = lower;
  const lastColon = lower.lastIndexOf(':');
  if (lastColon !== -1 && lower.slice(lastColon + 1).includes('.')) {
    const ipv4Part = lower.slice(lastColon + 1);
    const ipv4Int = parseIpv4ToInt(ipv4Part);
    if (ipv4Int === null) return null;
    const high = ((ipv4Int >>> 16) & 0xffff).toString(16);
    const low = (ipv4Int & 0xffff).toString(16);
    normalized = `${lower.slice(0, lastColon)}:${high}:${low}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) {
    return null;
  }

  const fullParts = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (fullParts.length !== 8) return null;

  const groups = [];
  for (const part of fullParts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

function isPrivateOrReservedIpv6(ip) {
  const groups = expandIpv6ToGroups(ip);
  if (!groups) return true; // Fail closed on malformed/zoned IPv6

  const isAllZeroPrefix = (count) => groups.slice(0, count).every((g) => g === 0);

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (isAllZeroPrefix(7) && (groups[7] === 0 || groups[7] === 1)) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6) -> validate embedded IPv4 strictly
  if (isAllZeroPrefix(5) && groups[5] === 0xffff) {
    const embeddedIpv4 = [
      (groups[6] >>> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >>> 8) & 0xff,
      groups[7] & 0xff,
    ].join('.');
    return isPrivateOrReservedIpv4(embeddedIpv4);
  }

  // ::ffff:0:0:0/96 (IPv4-translated) and deprecated IPv4-compatible ::/96
  if (isAllZeroPrefix(6) || (isAllZeroPrefix(4) && groups[4] === 0xffff && groups[5] === 0)) {
    return true;
  }

  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    return true;
  }

  // 100::/64 (discard-only)
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return true;
  }

  // 2001::/32 (Teredo), 2001:2::/48 (benchmarking), 2001:10::/28 (ORCHID), 2001:db8::/32 (docs)
  if (
    groups[0] === 0x2001 &&
    (groups[1] === 0x0000 ||
      groups[1] === 0x0db8 ||
      (groups[1] === 0x0002 && groups[2] === 0x0000) ||
      (groups[1] >= 0x0010 && groups[1] <= 0x002f))
  ) {
    return true;
  }

  // 2002::/16 (6to4 tunneling — can embed private IPv4 addresses)
  if (groups[0] === 0x2002) {
    return true;
  }

  // fc00::/7 (Unique Local Addresses)
  if ((groups[0] & 0xfe00) === 0xfc00) {
    return true;
  }

  // fe80::/10 (Link-local) and fec0::/10 (deprecated site-local)
  if ((groups[0] & 0xffc0) === 0xfe80 || (groups[0] & 0xffc0) === 0xfec0) {
    return true;
  }

  // ff00::/8 (Multicast)
  if ((groups[0] & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

function isPrivateOrReservedIp(rawIp) {
  if (typeof rawIp !== 'string' || !rawIp.trim()) return true;
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  const version = net.isIP(cleaned);
  if (version === 4) return isPrivateOrReservedIpv4(cleaned);
  if (version === 6) return isPrivateOrReservedIpv6(cleaned);
  return true; // Fail closed if not a valid IP literal
}

function isPrivateOrLoopbackHost(hostname) {
  if (typeof hostname !== 'string') return true;
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!normalized) return true;

  if (BLOCKED_EXACT_HOSTS.has(normalized)) {
    return true;
  }

  if (BLOCKED_HOST_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) {
    return true;
  }

  // Block raw IPv4 / IPv6 literals completely (including 127.0.0.1, 169.254.169.254, RFC1918, ::1)
  if (net.isIP(normalized) !== 0) {
    return true;
  }

  // Block numeric-only / hex / octal IP shorthand hostnames (e.g. 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(normalized)) {
    return true;
  }

  // Block single-label internal hostnames without a public TLD
  if (!normalized.includes('.')) {
    return true;
  }

  return false;
}

async function resolveAndValidatePublicHost(hostname, options = {}) {
  const lookupFn = options.lookup || dns.promises.lookup;
  const timeoutMs = options.timeoutMs ?? config.dnsLookupTimeoutMs;

  if (isPrivateOrLoopbackHost(hostname)) {
    return {
      valid: false,
      error: 'Private or local network addresses are not allowed.',
      code: 'SSRF_BLOCKED',
    };
  }

  const normalizedHost = hostname.trim().toLowerCase().replace(/\.+$/, '');

  let timer = null;
  try {
    const lookupPromise = Promise.resolve(lookupFn(normalizedHost, { all: true, verbatim: true }));
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error('DNS resolution timed out');
        err.code = 'DNS_TIMEOUT';
        reject(err);
      }, timeoutMs);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
    });

    const records = await Promise.race([lookupPromise, timeoutPromise]);
    if (!Array.isArray(records) || records.length === 0) {
      return {
        valid: false,
        error: 'Unable to verify destination host safely.',
        code: 'SSRF_BLOCKED',
      };
    }

    const validatedAddresses = [];
    for (const record of records) {
      const address = record && typeof record.address === 'string' ? record.address : '';
      const family = record && (record.family === 4 || record.family === 6) ? record.family : net.isIP(address);
      if (!address || (family !== 4 && family !== 6) || isPrivateOrReservedIp(address)) {
        return {
          valid: false,
          error: 'Destination resolved to a restricted or non-public network address.',
          code: 'SSRF_BLOCKED',
        };
      }
      validatedAddresses.push({ address, family });
    }

    return {
      valid: true,
      hostname: normalizedHost,
      addresses: validatedAddresses,
    };
  } catch {
    // Fail closed when DNS verification cannot be completed
    return {
      valid: false,
      error: 'Unable to verify destination host safely.',
      code: 'SSRF_BLOCKED',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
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
  // Reject trailing dots or raw IP/private hosts before allowlist lookup
  if (host.endsWith('.') || isPrivateOrLoopbackHost(host)) {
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
    hostname: host,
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
  if (typeof candidate !== 'string' || candidate.length > 4096 || /[\r\n\0]/.test(candidate)) {
    return false;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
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
  isPrivateOrReservedIp,
  isPrivateOrLoopbackHost,
  resolveAndValidatePublicHost,
  validateVideoUrl,
  validateFormatId,
  isSafeHttpUrl,
  sanitizeDownloadFilename,
};
