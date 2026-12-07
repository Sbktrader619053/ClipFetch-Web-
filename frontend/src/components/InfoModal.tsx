import { useEffect } from 'react';
import { X } from 'lucide-react';
import type { InfoModalType } from '../types/video';

interface InfoModalProps {
  activeModal: InfoModalType;
  onClose: () => void;
}

const MODAL_CONTENT: Record<Exclude<InfoModalType, null>, { title: string; paragraphs: string[] }> = {
  about: {
    title: 'About ClipFetch',
    paragraphs: [
      'ClipFetch is a lightweight, responsive web utility built for inspecting and saving publicly accessible TikTok, Facebook, and Instagram videos from any mobile or desktop browser.',
      'Videos are processed on demand via an isolated backend service using yt-dlp and FFmpeg, with strict size limits and automatic temporary file cleanup.',
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    paragraphs: [
      'ClipFetch does not require accounts, sign-in, or personal profiles. Submitted video URLs are processed solely to fetch video metadata and stream your requested download.',
      'Temporary files created during download preparation are automatically removed immediately after streaming completes. Recent Activity is stored only inside your own browser localStorage and can be cleared anytime.',
    ],
  },
  terms: {
    title: 'Terms of Use',
    paragraphs: [
      'You are responsible for respecting content creators, copyright laws, and the terms of service of TikTok, Facebook, and Instagram. Only download videos that you own or have explicit permission to save.',
      'ClipFetch strictly supports publicly accessible links and does not bypass private accounts, login walls, authentication controls, or DRM protections.',
    ],
  },
  contact: {
    title: 'Contact & Support',
    paragraphs: [
      'Running into an issue with a public video link or backend connection? Verify the API status badge in the top navigation bar—free-tier Render servers may take 20–40 seconds to wake up after inactivity.',
      'For deployment questions or takedown/abuse inquiries, contact the site administrator through your repository issue tracker or hosting dashboard.',
    ],
  },
};

export function InfoModal({ activeModal, onClose }: InfoModalProps) {
  useEffect(() => {
    if (!activeModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeModal, onClose]);

  if (!activeModal) return null;

  const content = MODAL_CONTENT[activeModal];

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="info-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card">
        <div className="modal-header">
          <h2 id="info-modal-title" className="modal-title">
            {content.title}
          </h2>
          <button type="button" className="input-action-btn" onClick={onClose} aria-label="Close dialog">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {content.paragraphs.map((text, idx) => (
            <p key={idx}>{text}</p>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
