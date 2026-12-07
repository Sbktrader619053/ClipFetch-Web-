import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Footer } from './components/Footer';
import { HeroDownloader } from './components/HeroDownloader';
import { HowItWorks } from './components/HowItWorks';
import { InfoModal } from './components/InfoModal';
import { Navbar, type ServerStatus } from './components/Navbar';
import { RecentActivity } from './components/RecentActivity';
import { VideoPreviewCard } from './components/VideoPreviewCard';
import { useRecentDownloads } from './hooks/useRecentDownloads';
import {
  ApiClientError,
  checkBackendHealth,
  downloadVideoStream,
  extractVideoInfo,
  isApiConfigured,
} from './services/api';
import type { DownloadProgress, ExtractedVideo, InfoModalType, VideoFormat } from './types/video';
import { detectPlatform, extractUrlFromText } from './utils/urlParser';

export function App() {
  const [urlInput, setUrlInput] = useState('');
  const [serverStatus, setServerStatus] = useState<ServerStatus>(isApiConfigured() ? 'checking' : 'unconfigured');
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractedVideo, setExtractedVideo] = useState<ExtractedVideo | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<VideoFormat | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [lastAttemptedAction, setLastAttemptedAction] = useState<'extract' | 'download' | null>(null);
  const [activeModal, setActiveModal] = useState<InfoModalType>(null);

  const downloadAbortRef = useRef<AbortController | null>(null);
  const { items: recentItems, addRecent, removeRecent, clearRecent } = useRecentDownloads();

  const detectedPlatform = useMemo(() => detectPlatform(urlInput), [urlInput]);

  const refreshHealth = useCallback(async () => {
    if (!isApiConfigured()) {
      setServerStatus('unconfigured');
      return;
    }

    setServerStatus('checking');
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 15_000);

    try {
      const health = await checkBackendHealth(controller.signal);
      setServerStatus(health.status === 'ok' ? 'online' : 'offline');
    } catch {
      setServerStatus('offline');
    } finally {
      window.clearTimeout(timeoutId);
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  const handleUrlChange = useCallback((value: string) => {
    const cleaned = value.includes('https://') ? extractUrlFromText(value) : value;
    setUrlInput(cleaned);
    setErrorMessage(null);
    setStatusMessage(null);
  }, []);

  const handlePaste = useCallback(async () => {
    setErrorMessage(null);
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      setErrorMessage('Clipboard paste is restricted in this browser. Tap the input box and press Paste manually.');
      setLastAttemptedAction(null);
      return;
    }

    try {
      const text = await navigator.clipboard.readText();
      const extracted = extractUrlFromText(text);
      if (!extracted) {
        setErrorMessage('Your clipboard is empty. Copy a video link first and tap Paste.');
        setLastAttemptedAction(null);
        return;
      }
      setUrlInput(extracted);
      setStatusMessage('Link pasted. Tap Download to inspect available qualities.');
    } catch {
      setErrorMessage('Clipboard permission was denied. Tap inside the URL box and paste manually.');
      setLastAttemptedAction(null);
    }
  }, []);

  const handleClear = useCallback(() => {
    setUrlInput('');
    setExtractedVideo(null);
    setSelectedFormat(null);
    setErrorMessage(null);
    setStatusMessage(null);
    setLastAttemptedAction(null);
  }, []);

  const runExtraction = useCallback(async (targetUrl: string) => {
    const cleaned = extractUrlFromText(targetUrl);
    if (!cleaned) {
      setErrorMessage('Please paste a public TikTok, Facebook, or Instagram video link.');
      setLastAttemptedAction(null);
      return;
    }

    const platform = detectPlatform(cleaned);
    if (platform !== 'TikTok' && platform !== 'Facebook' && platform !== 'Instagram') {
      setErrorMessage(
        'Unsupported link. ClipFetch supports publicly accessible HTTPS links from TikTok, Facebook, and Instagram.',
      );
      setLastAttemptedAction(null);
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);
    setExtractedVideo(null);
    setSelectedFormat(null);
    setIsExtracting(true);
    setLastAttemptedAction('extract');

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 45_000);

    try {
      const info = await extractVideoInfo(cleaned, controller.signal);
      setExtractedVideo(info);
      setSelectedFormat(info.formats[0] ?? null);
      setServerStatus('online');
      setStatusMessage('Video ready. Choose your preferred quality and tap Save Video.');
    } catch (err) {
      const message =
        err instanceof ApiClientError
          ? err.message
          : 'Unable to extract video details right now. Please retry.';
      setErrorMessage(message);
      if (err instanceof ApiClientError && err.code === 'NETWORK_ERROR') {
        setServerStatus('offline');
      }
    } finally {
      window.clearTimeout(timeoutId);
      setIsExtracting(false);
    }
  }, []);

  const handleFormSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      void runExtraction(urlInput);
    },
    [runExtraction, urlInput],
  );

  const runDownload = useCallback(async () => {
    if (!extractedVideo || !selectedFormat) return;

    setErrorMessage(null);
    setStatusMessage(null);
    setIsDownloading(true);
    setDownloadProgress({ loadedBytes: 0, totalBytes: selectedFormat.fileSizeBytes, percent: null });
    setLastAttemptedAction('download');

    const controller = new AbortController();
    downloadAbortRef.current = controller;

    try {
      const result = await downloadVideoStream({
        url: extractedVideo.sourceUrl,
        formatId: selectedFormat.formatId,
        title: extractedVideo.title,
        onProgress: (progress) => setDownloadProgress(progress),
        signal: controller.signal,
      });

      addRecent({
        platform: extractedVideo.platform,
        title: extractedVideo.title,
        sourceUrl: extractedVideo.sourceUrl,
        formatLabel: selectedFormat.label,
      });

      setStatusMessage(`Saved "${result.fileName}" — check your browser Downloads folder.`);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'ABORTED') {
        setStatusMessage('Download cancelled.');
      } else {
        const message =
          err instanceof ApiClientError
            ? err.message
            : 'Download failed. Please check your connection and try again.';
        setErrorMessage(message);
      }
    } finally {
      downloadAbortRef.current = null;
      setIsDownloading(false);
      setDownloadProgress(null);
    }
  }, [addRecent, extractedVideo, selectedFormat]);

  const handleCancelDownload = useCallback(() => {
    downloadAbortRef.current?.abort();
  }, []);

  const handleRetry = useCallback(() => {
    if (lastAttemptedAction === 'download' && extractedVideo && selectedFormat) {
      void runDownload();
    } else {
      void runExtraction(urlInput);
    }
  }, [extractedVideo, lastAttemptedAction, runDownload, runExtraction, selectedFormat, urlInput]);

  const handleReloadRecent = useCallback(
    (sourceUrl: string) => {
      setUrlInput(sourceUrl);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      void runExtraction(sourceUrl);
    },
    [runExtraction],
  );

  return (
    <div className="app-shell">
      <Navbar serverStatus={serverStatus} onRefreshStatus={() => void refreshHealth()} />

      <main className="main-content">
        <div className="container" style={{ display: 'flex', flexDirection: 'column', gap: 36 }}>
          <HeroDownloader
            urlInput={urlInput}
            detectedPlatform={detectedPlatform}
            isExtracting={isExtracting}
            errorMessage={errorMessage}
            statusMessage={statusMessage}
            canRetry={lastAttemptedAction !== null}
            onUrlChange={handleUrlChange}
            onPasteClick={() => void handlePaste()}
            onClearClick={handleClear}
            onSubmit={handleFormSubmit}
            onRetry={handleRetry}
          />

          {extractedVideo && selectedFormat && (
            <VideoPreviewCard
              video={extractedVideo}
              selectedFormat={selectedFormat}
              isDownloading={isDownloading}
              progress={downloadProgress}
              onSelectFormat={setSelectedFormat}
              onDownload={() => void runDownload()}
              onCancelDownload={handleCancelDownload}
            />
          )}

          <RecentActivity
            items={recentItems}
            onReloadUrl={handleReloadRecent}
            onRemoveItem={removeRecent}
            onClearAll={clearRecent}
          />

          <HowItWorks />
        </div>
      </main>

      <Footer onOpenModal={setActiveModal} />
      <InfoModal activeModal={activeModal} onClose={() => setActiveModal(null)} />
    </div>
  );
}

export default App;
