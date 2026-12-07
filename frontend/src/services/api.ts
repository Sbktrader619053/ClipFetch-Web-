import type { BackendHealth, DownloadProgress, ExtractedVideo } from '../types/video';

const RAW_API_BASE = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

export class ApiClientError extends Error {
  status?: number;
  code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export function isApiConfigured(): boolean {
  return RAW_API_BASE.length > 0;
}

function getApiBaseUrl(): string {
  if (!RAW_API_BASE) {
    throw new ApiClientError(
      'Backend API URL is not configured. Set VITE_API_BASE_URL in your Vercel environment variables and redeploy.',
      undefined,
      'API_NOT_CONFIGURED',
    );
  }
  return RAW_API_BASE;
}

async function parseErrorResponse(response: Response): Promise<ApiClientError> {
  try {
    const data = (await response.json()) as { error?: string; code?: string };
    return new ApiClientError(
      data.error || `Request failed with status ${response.status}.`,
      response.status,
      data.code,
    );
  } catch {
    return new ApiClientError(
      `The server returned an unexpected response (${response.status}). Please try again.`,
      response.status,
    );
  }
}

export async function checkBackendHealth(signal?: AbortSignal): Promise<BackendHealth> {
  const baseUrl = getApiBaseUrl();
  const response = await fetch(`${baseUrl}/api/health`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  return (await response.json()) as BackendHealth;
}

export async function extractVideoInfo(url: string, signal?: AbortSignal): Promise<ExtractedVideo> {
  const baseUrl = getApiBaseUrl();

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ url }),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError('Request timed out. The server may be waking up—please retry.', 408, 'TIMEOUT');
    }
    throw new ApiClientError(
      'Could not reach the ClipFetch backend server. Check your internet connection or wait a moment for the Render server to wake up.',
      undefined,
      'NETWORK_ERROR',
    );
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  return (await response.json()) as ExtractedVideo;
}

function parseFilenameFromHeader(disposition: string | null, fallbackTitle: string): string {
  if (disposition) {
    const match = disposition.match(/filename="?([^";\n]+)"?/i);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  const safeBase = fallbackTitle
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'clipfetch_video';
  return `${safeBase}.mp4`;
}

export interface StreamDownloadOptions {
  url: string;
  formatId: string;
  title: string;
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

export async function downloadVideoStream({
  url,
  formatId,
  title,
  onProgress,
  signal,
}: StreamDownloadOptions): Promise<{ fileName: string; sizeBytes: number }> {
  const baseUrl = getApiBaseUrl();

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, formatId, title }),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError('Download cancelled.', undefined, 'ABORTED');
    }
    throw new ApiClientError(
      'Network error while starting the download. Please check your connection and retry.',
      undefined,
      'NETWORK_ERROR',
    );
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const contentType = response.headers.get('Content-Type') || 'video/mp4';
  const contentLengthHeader = response.headers.get('Content-Length');
  const totalBytes = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : null;
  const validTotal = totalBytes && Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : null;
  const fileName = parseFilenameFromHeader(response.headers.get('Content-Disposition'), title);

  let blob: Blob;
  let loadedBytes = 0;

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const copy = new Uint8Array(new ArrayBuffer(value.byteLength));
        copy.set(value);
        chunks.push(copy);
        loadedBytes += value.byteLength;
        onProgress?.({
          loadedBytes,
          totalBytes: validTotal,
          percent: validTotal ? Math.min(100, Math.round((loadedBytes / validTotal) * 100)) : null,
        });
      }
    }

    blob = new Blob(chunks, { type: contentType });
  } else {
    blob = await response.blob();
    loadedBytes = blob.size;
    onProgress?.({ loadedBytes, totalBytes: loadedBytes, percent: 100 });
  }

  // Trigger browser-native download compatible with Android Chrome, iOS Safari, and Desktop
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  // Revoke after browser has handed off the file to the system download manager
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 60_000);

  return { fileName, sizeBytes: loadedBytes };
}
