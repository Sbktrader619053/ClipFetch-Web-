import { useState } from 'react';
import { CheckCircle2, Download, Film, Loader2, X } from 'lucide-react';
import type { DownloadProgress, ExtractedVideo, VideoFormat } from '../types/video';
import { formatDuration, formatFileSize, isSafeHttpUrl } from '../utils/urlParser';

interface VideoPreviewCardProps {
  video: ExtractedVideo;
  selectedFormat: VideoFormat;
  isDownloading: boolean;
  progress: DownloadProgress | null;
  onSelectFormat: (format: VideoFormat) => void;
  onDownload: () => void;
  onCancelDownload: () => void;
}

export function VideoPreviewCard({
  video,
  selectedFormat,
  isDownloading,
  progress,
  onSelectFormat,
  onDownload,
  onCancelDownload,
}: VideoPreviewCardProps) {
  const [thumbFailed, setThumbFailed] = useState(false);
  const durationLabel = formatDuration(video.durationSeconds);
  const showThumb = !thumbFailed && isSafeHttpUrl(video.thumbnail);

  return (
    <section className="preview-card" aria-label="Extracted video preview">
      <div className="preview-header">
        <div className="thumb-box">
          {showThumb ? (
            <img
              src={video.thumbnail ?? ''}
              alt={video.title}
              className="thumb-img"
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setThumbFailed(true)}
            />
          ) : (
            <Film size={34} color="#06b6d4" aria-hidden="true" />
          )}
          {durationLabel && <span className="duration-badge">{durationLabel}</span>}
        </div>

        <div className="preview-meta">
          <div className="meta-badges">
            <span className="platform-tag">
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>{video.platform}</span>
            </span>
            <span className="platform-tag" style={{ borderColor: 'rgba(148,163,184,0.28)', color: '#cbd5e1', background: 'rgba(148,163,184,0.1)' }}>
              {selectedFormat.ext.toUpperCase()}
            </span>
          </div>

          <h2 className="preview-title">{video.title}</h2>

          {video.uploader && <p className="preview-uploader">Creator: {video.uploader}</p>}
        </div>
      </div>

      <div className="formats-section">
        <span className="section-label">Choose Format &amp; Quality</span>
        <div className="format-grid" role="radiogroup" aria-label="Available video qualities">
          {video.formats.map((format) => {
            const isSelected = format.formatId === selectedFormat.formatId;
            return (
              <button
                key={`${format.formatId}-${format.label}`}
                type="button"
                role="radio"
                aria-checked={isSelected}
                className={`format-option ${isSelected ? 'selected' : ''}`}
                onClick={() => onSelectFormat(format)}
                disabled={isDownloading}
              >
                <span className="format-option-title">{format.label}</span>
                <span className="format-option-sub">
                  {format.resolution} • {formatFileSize(format.fileSizeBytes)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {isDownloading && (
        <div className="progress-panel" role="status" aria-live="polite">
          <div className="progress-row">
            <span>
              {progress && progress.loadedBytes > 0
                ? `Downloading… ${formatFileSize(progress.loadedBytes)}${
                    progress.totalBytes ? ` / ${formatFileSize(progress.totalBytes)}` : ''
                  }`
                : 'Preparing video stream on server…'}
            </span>
            <strong>{progress?.percent !== null && progress?.percent !== undefined ? `${progress.percent}%` : 'Working'}</strong>
          </div>
          <div className="progress-track">
            {progress?.percent !== null && progress?.percent !== undefined ? (
              <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
            ) : (
              <div className="progress-fill indeterminate" />
            )}
          </div>
        </div>
      )}

      <div className="preview-actions">
        <button type="button" className="btn-primary btn-coral" onClick={onDownload} disabled={isDownloading}>
          {isDownloading ? (
            <>
              <Loader2 size={18} className="spin" aria-hidden="true" />
              <span>Saving Video…</span>
            </>
          ) : (
            <>
              <Download size={18} aria-hidden="true" />
              <span>Save Video ({selectedFormat.label})</span>
            </>
          )}
        </button>

        {isDownloading && (
          <button type="button" className="btn-secondary" onClick={onCancelDownload}>
            <X size={16} aria-hidden="true" />
            <span>Cancel</span>
          </button>
        )}
      </div>
    </section>
  );
}
