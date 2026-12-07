import { Clock, History, RotateCw, Trash2, Video } from 'lucide-react';
import type { RecentDownload } from '../types/video';
import { formatRelativeTime } from '../utils/urlParser';

interface RecentActivityProps {
  items: RecentDownload[];
  onReloadUrl: (url: string) => void;
  onRemoveItem: (id: string) => void;
  onClearAll: () => void;
}

export function RecentActivity({ items, onReloadUrl, onRemoveItem, onClearAll }: RecentActivityProps) {
  return (
    <section id="recent" className="section-block" aria-labelledby="recent-heading">
      <div className="section-header">
        <h2 id="recent-heading" className="section-title">
          <History size={20} color="#06b6d4" aria-hidden="true" />
          <span>Recent Activity</span>
        </h2>

        {items.length > 0 && (
          <button type="button" className="btn-ghost" onClick={onClearAll}>
            <Trash2 size={15} aria-hidden="true" />
            <span>Clear All</span>
          </button>
        )}
      </div>

      {items.length === 0 ? (
        <div className="empty-card">
          <Video size={28} color="#64748b" aria-hidden="true" />
          <p style={{ fontWeight: 600, color: '#cbd5e1' }}>No downloads yet</p>
          <p style={{ fontSize: '0.86rem', maxWidth: 420 }}>
            Your recently saved videos will appear here in your browser for quick access. ClipFetch never stores your
            download history on any server.
          </p>
        </div>
      ) : (
        <div className="recent-list">
          {items.map((item) => (
            <article key={item.id} className="recent-item">
              <div className="recent-info">
                <div className="recent-title" title={item.title}>
                  {item.title}
                </div>
                <div className="recent-meta">
                  <span style={{ color: '#22d3ee', fontWeight: 600 }}>{item.platform}</span>
                  <span>•</span>
                  <span>{item.formatLabel}</span>
                  <span>•</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Clock size={12} aria-hidden="true" />
                    {formatRelativeTime(item.downloadedAt)}
                  </span>
                </div>
              </div>

              <div className="recent-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ minHeight: 38, padding: '0 12px', fontSize: '0.82rem' }}
                  onClick={() => onReloadUrl(item.sourceUrl)}
                >
                  <RotateCw size={14} aria-hidden="true" />
                  <span>Load</span>
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => onRemoveItem(item.id)}
                  aria-label={`Remove ${item.title} from recent activity`}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
