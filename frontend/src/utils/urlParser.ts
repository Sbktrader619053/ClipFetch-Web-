import type { DetectedPlatform } from '../types/video';

const PLATFORM_HOSTS: Record<string, 'TikTok' | 'Facebook' | 'Instagram'> = {
  'tiktok.com': 'TikTok',
  'www.tiktok.com': 'TikTok',
  'm.tiktok.com': 'TikTok',
  'vm.tiktok.com': 'TikTok',
  'vt.tiktok.com': 'TikTok',
  'facebook.com': 'Facebook',
  'www.facebook.com': 'Facebook',
  'm.facebook.com': 'Facebook',
  'web.facebook.com': 'Facebook',
  'fb.watch': 'Facebook',
  'instagram.com': 'Instagram',
  'www.instagram.com': 'Instagram',
  'instagr.am': 'Instagram',
};

const URL_EXTRACT_REGEX = /https:\/\/[^\s<>"]+/i;

export function extractUrlFromText(rawText: string): string {
  const trimmed = rawText.trim();
  const match = trimmed.match(URL_EXTRACT_REGEX);
  return match ? match[0] : trimmed;
}

export function detectPlatform(rawInput: string): DetectedPlatform {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return 'Unsupported';
    const host = parsed.hostname.toLowerCase();
    return PLATFORM_HOSTS[host] ?? 'Unsupported';
  } catch {
    return trimmed.length > 8 ? 'Unsupported' : null;
  }
}

export function isSafeHttpUrl(candidate: string | null | undefined): boolean {
  if (!candidate) return false;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function formatDuration(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatFileSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return 'Size auto';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatRelativeTime(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}
