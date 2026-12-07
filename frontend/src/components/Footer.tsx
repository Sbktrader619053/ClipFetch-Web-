import type { InfoModalType } from '../types/video';

interface FooterProps {
  onOpenModal: (modal: Exclude<InfoModalType, null>) => void;
}

export function Footer({ onOpenModal }: FooterProps) {
  const year = new Date().getFullYear();

  return (
    <footer className="footer">
      <div className="container footer-inner">
        <div>
          <p className="footer-copy">© {year} ClipFetch. For personal, authorized, publicly accessible media only.</p>
        </div>

        <nav className="footer-links" aria-label="Footer Information">
          <button type="button" className="footer-link-btn" onClick={() => onOpenModal('about')}>
            About
          </button>
          <button type="button" className="footer-link-btn" onClick={() => onOpenModal('privacy')}>
            Privacy Policy
          </button>
          <button type="button" className="footer-link-btn" onClick={() => onOpenModal('terms')}>
            Terms
          </button>
          <button type="button" className="footer-link-btn" onClick={() => onOpenModal('contact')}>
            Contact
          </button>
        </nav>
      </div>
    </footer>
  );
}
