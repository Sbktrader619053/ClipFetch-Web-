import { ClipboardPaste, Download, ShieldCheck, SlidersHorizontal } from 'lucide-react';

export function HowItWorks() {
  return (
    <section id="how-it-works" className="section-block" aria-labelledby="how-heading">
      <div className="section-header">
        <h2 id="how-heading" className="section-title">
          <ShieldCheck size={20} color="#06b6d4" aria-hidden="true" />
          <span>How ClipFetch Works</span>
        </h2>
      </div>

      <div className="steps-grid">
        <article className="step-card">
          <span className="step-icon" aria-hidden="true">
            <ClipboardPaste size={20} />
          </span>
          <h3>1. Paste a Public Link</h3>
          <p>Copy a public TikTok, Facebook, or Instagram video URL and tap Paste. ClipFetch detects the platform automatically.</p>
        </article>

        <article className="step-card">
          <span className="step-icon" aria-hidden="true">
            <SlidersHorizontal size={20} />
          </span>
          <h3>2. Pick Your Quality</h3>
          <p>Preview the thumbnail, title, and duration, then choose from the available video resolutions and formats.</p>
        </article>

        <article className="step-card">
          <span className="step-icon" aria-hidden="true">
            <Download size={20} />
          </span>
          <h3>3. Save Directly</h3>
          <p>Your video streams safely to your phone or computer browser, and temporary files are removed immediately after delivery.</p>
        </article>
      </div>
    </section>
  );
}
