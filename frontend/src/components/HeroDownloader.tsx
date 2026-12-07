import type { FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  Link2,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { DetectedPlatform } from '../types/video';

interface HeroDownloaderProps {
  urlInput: string;
  detectedPlatform: DetectedPlatform;
  isExtracting: boolean;
  errorMessage: string | null;
  statusMessage: string | null;
  canRetry: boolean;
  onUrlChange: (value: string) => void;
  onPasteClick: () => void;
  onClearClick: () => void;
  onSubmit: (event: FormEvent) => void;
  onRetry: () => void;
}

export function HeroDownloader({
  urlInput,
  detectedPlatform,
  isExtracting,
  errorMessage,
  statusMessage,
  canRetry,
  onUrlChange,
  onPasteClick,
  onClearClick,
  onSubmit,
  onRetry,
}: HeroDownloaderProps) {
  return (
    <section id="downloader" className="hero" aria-labelledby="hero-heading">
      <div className="hero-eyebrow">
        <Sparkles size={14} aria-hidden="true" />
        <span>Fast • Secure • Mobile &amp; Desktop Ready</span>
      </div>

      <h1 id="hero-heading" className="hero-title">
        Download Videos. <span className="hero-title-accent">Simply &amp; Fast.</span>
      </h1>

      <p className="hero-subtitle">
        Paste any publicly accessible TikTok, Facebook, or Instagram video link to inspect available qualities and save
        directly to your device.
      </p>

      <div className="platform-pills" aria-label="Supported platforms">
        <span className={`platform-pill tiktok ${detectedPlatform === 'TikTok' ? 'active' : ''}`}>
          <span className="dot" aria-hidden="true" />
          TikTok
        </span>
        <span className={`platform-pill facebook ${detectedPlatform === 'Facebook' ? 'active' : ''}`}>
          <span className="dot" aria-hidden="true" />
          Facebook
        </span>
        <span className={`platform-pill instagram ${detectedPlatform === 'Instagram' ? 'active' : ''}`}>
          <span className="dot" aria-hidden="true" />
          Instagram
        </span>
      </div>

      <div className="downloader-card">
        <form className="input-form" onSubmit={onSubmit} noValidate>
          <div className="url-input-wrap">
            <Link2 size={19} className="url-input-icon" aria-hidden="true" />
            <input
              id="video-url-input"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              className="url-input"
              placeholder="Paste TikTok, Facebook, or Instagram video link..."
              aria-label="Video URL"
              value={urlInput}
              onChange={(e) => onUrlChange(e.target.value)}
              disabled={isExtracting}
            />
            {urlInput ? (
              <button
                type="button"
                className="input-action-btn"
                onClick={onClearClick}
                disabled={isExtracting}
                aria-label="Clear URL"
                title="Clear link"
              >
                <X size={16} />
              </button>
            ) : (
              <button
                type="button"
                className="input-action-btn"
                onClick={onPasteClick}
                disabled={isExtracting}
                aria-label="Paste URL from clipboard"
              >
                <ClipboardPaste size={15} />
                <span>Paste</span>
              </button>
            )}
          </div>

          <button type="submit" className="btn-primary" disabled={isExtracting}>
            {isExtracting ? (
              <>
                <Loader2 size={18} className="spin" aria-hidden="true" />
                <span>Analyzing…</span>
              </>
            ) : (
              <>
                <Download size={18} aria-hidden="true" />
                <span>Download</span>
              </>
            )}
          </button>
        </form>

        <div className="detected-bar">
          <span>
            {detectedPlatform === 'TikTok' || detectedPlatform === 'Facebook' || detectedPlatform === 'Instagram'
              ? `Detected platform: ${detectedPlatform}`
              : detectedPlatform === 'Unsupported'
                ? 'Link must be a public https:// TikTok, Facebook, or Instagram URL.'
                : 'Works on Android, iPhone, tablet, and desktop browsers.'}
          </span>
        </div>

        {errorMessage && (
          <div className="banner error" role="alert">
            <div className="banner-content">
              <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
            {canRetry && (
              <button type="button" className="btn-secondary" onClick={onRetry} disabled={isExtracting}>
                <RotateCcw size={15} aria-hidden="true" />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}

        {statusMessage && !errorMessage && (
          <div className="banner success" role="status">
            <div className="banner-content">
              <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
              <span>{statusMessage}</span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
