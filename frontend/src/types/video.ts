export type SupportedPlatform = 'TikTok' | 'Facebook' | 'Instagram';
export type DetectedPlatform = SupportedPlatform | 'Unsupported' | null;

export interface VideoFormat {
  formatId: string;
  label: string;
  ext: string;
  resolution: string;
  fileSizeBytes: number | null;
  hasAudio: boolean;
  requiresMerge: boolean;
}

export interface ExtractedVideo {
  platform: SupportedPlatform;
  sourceUrl: string;
  title: string;
  uploader: string | null;
  thumbnail: string | null;
  durationSeconds: number | null;
  formats: VideoFormat[];
}

export interface BackendHealth {
  status: string;
  service: string;
  uptimeSeconds: number;
  ytDlpAvailable: boolean;
  ytDlpVersion: string | null;
  ffmpegAvailable: boolean;
  maxFileSizeMb: number;
  supportedPlatforms: string[];
  timestamp: string;
}

export interface RecentDownload {
  id: string;
  platform: SupportedPlatform;
  title: string;
  sourceUrl: string;
  formatLabel: string;
  downloadedAt: number;
}

export interface DownloadProgress {
  loadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
}

export type InfoModalType = 'about' | 'privacy' | 'terms' | 'contact' | null;
