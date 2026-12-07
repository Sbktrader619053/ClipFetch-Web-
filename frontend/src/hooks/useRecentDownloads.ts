import { useCallback, useEffect, useState } from 'react';
import type { RecentDownload, SupportedPlatform } from '../types/video';

const STORAGE_KEY = 'clipfetch_recent_downloads_v1';
const MAX_ITEMS = 12;

function readStoredHistory(): RecentDownload[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RecentDownload =>
        item &&
        typeof item.id === 'string' &&
        typeof item.title === 'string' &&
        typeof item.sourceUrl === 'string' &&
        typeof item.platform === 'string' &&
        typeof item.formatLabel === 'string' &&
        typeof item.downloadedAt === 'number',
    );
  } catch {
    return [];
  }
}

export function useRecentDownloads() {
  const [items, setItems] = useState<RecentDownload[]>(() => readStoredHistory());

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignore storage quota or private mode restrictions
    }
  }, [items]);

  const addRecent = useCallback(
    (entry: { platform: SupportedPlatform; title: string; sourceUrl: string; formatLabel: string }) => {
      const nextItem: RecentDownload = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        platform: entry.platform,
        title: entry.title,
        sourceUrl: entry.sourceUrl,
        formatLabel: entry.formatLabel,
        downloadedAt: Date.now(),
      };
      setItems((prev) => [nextItem, ...prev.filter((i) => i.sourceUrl !== entry.sourceUrl)].slice(0, MAX_ITEMS));
    },
    [],
  );

  const removeRecent = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearRecent = useCallback(() => {
    setItems([]);
  }, []);

  return { items, addRecent, removeRecent, clearRecent };
}
