import { RefreshCw } from 'lucide-react';

export type ServerStatus = 'checking' | 'online' | 'offline' | 'unconfigured';

interface NavbarProps {
  serverStatus: ServerStatus;
  onRefreshStatus: () => void;
}

export function Navbar({ serverStatus, onRefreshStatus }: NavbarProps) {
  const statusMeta: Record<ServerStatus, { dot: string; label: string }> = {
    online: { dot: 'online', label: 'API Online' },
    checking: { dot: 'checking', label: 'Connecting…' },
    offline: { dot: 'offline', label: 'API Offline' },
    unconfigured: { dot: 'warning', label: 'Set API URL' },
  };

  const current = statusMeta[serverStatus];

  return (
    <header className="navbar">
      <div className="container navbar-inner">
        <a href="#downloader" className="brand" aria-label="ClipFetch Home">
          <span className="brand-mark" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 64 64" fill="none">
              <path d="M18 14L40 28L18 42V14Z" fill="#06B6D4" />
              <path
                d="M44 26V48M44 48L35 39M44 48L53 39"
                stroke="#F97316"
                strokeWidth="6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span className="brand-name">ClipFetch</span>
        </a>

        <nav className="nav-links" aria-label="Primary Navigation">
          <a href="#downloader">Downloader</a>
          <a href="#how-it-works">How It Works</a>
          <a href="#recent">Recent</a>
        </nav>

        <button
          type="button"
          className="status-pill"
          onClick={onRefreshStatus}
          title="Check backend server connection"
          aria-label={`Backend status: ${current.label}. Click to refresh.`}
        >
          <span className={`status-dot ${current.dot}`} aria-hidden="true" />
          <span>{current.label}</span>
          <RefreshCw size={13} className={serverStatus === 'checking' ? 'spin' : undefined} />
        </button>
      </div>
    </header>
  );
}
