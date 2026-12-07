# ClipFetch — Video Downloader Web Application

ClipFetch is a responsive, mobile-first SaaS web application for inspecting and downloading publicly accessible **TikTok**, **Facebook**, and **Instagram** videos. It is designed to be managed and deployed completely from an Android phone browser using **GitHub**, **Render** (Backend), and **Vercel** (Frontend) — no local computer or terminal required.

---

## Project Structure

```text
/frontend
  ├── index.html
  ├── package.json
  ├── tsconfig.json
  ├── vite.config.ts
  ├── vercel.json
  ├── .env.example
  └── src/
      ├── App.tsx
      ├── main.tsx
      ├── vite-env.d.ts
      ├── styles/global.css
      ├── types/video.ts
      ├── utils/urlParser.ts
      ├── services/api.ts
      ├── hooks/useRecentDownloads.ts
      └── components/
          ├── Navbar.tsx
          ├── HeroDownloader.tsx
          ├── VideoPreviewCard.tsx
          ├── RecentActivity.tsx
          ├── HowItWorks.tsx
          ├── Footer.tsx
          └── InfoModal.tsx
/backend
  ├── Dockerfile
  ├── package.json
  ├── server.js
  ├── .env.example
  ├── src/
  │   ├── app.js
  │   ├── config.js
  │   ├── middleware/rateLimiter.js
  │   ├── services/ytDlpService.js
  │   └── utils/urlValidator.js
  └── tests/
      └── api.test.js
/render.yaml
/vercel.json
/.gitignore
/README.md
```

---

## Environment Variables

### Frontend (Configure in **Vercel -> Project Settings -> Environment Variables**)

| Variable | Required | Example Value | Purpose |
| --- | --- | --- | --- |
| `VITE_API_BASE_URL` | Yes | `https://clipfetch-api.onrender.com` | Public HTTPS URL of your Render backend (no trailing slash). |

### Backend (Configure in **Render -> Service -> Environment**)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `10000` | HTTP port bound by Express inside the Docker container. |
| `NODE_ENV` | `production` | Express runtime mode. |
| `CORS_ORIGIN` | *(set to your Vercel URL)* | Comma-separated allowed frontend origin(s), e.g. `https://clipfetch.vercel.app`. |
| `MAX_FILE_SIZE_MB` | `100` | Maximum downloadable video size in MB (protects Render free-tier memory/disk). |
| `EXTRACT_TIMEOUT_MS` | `30000` | Timeout in milliseconds for `/api/extract`. |
| `DOWNLOAD_TIMEOUT_MS` | `120000` | Timeout in milliseconds for `/api/download`. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit time window in milliseconds. |
| `RATE_LIMIT_MAX_REQUESTS` | `20` | Maximum requests per IP per window on `/api/extract` and `/api/download`. |

---

## Android-Browser Deployment Guide (No Computer Needed)

### Step 1 — Push Project to GitHub
1. In Google AI Studio, open the project menu and select **Push to GitHub** (or export ZIP and upload to a new GitHub repository from your Android browser).
2. Confirm that `frontend/`, `backend/`, `render.yaml`, and `vercel.json` appear in your GitHub repository.

### Step 2 — Deploy Backend on Render (Free Tier)
1. Open [dashboard.render.com](https://dashboard.render.com) in Chrome on your Android phone and sign in with GitHub.
2. Tap **New +** -> **Blueprint**.
3. Select your `ClipFetch` GitHub repository. Render automatically detects `/render.yaml` and `backend/Dockerfile` (which installs Node.js 20, Python 3, FFmpeg, and the latest `yt-dlp` automatically).
4. When prompted for `CORS_ORIGIN`, leave it blank for a moment (you will paste your Vercel URL in Step 4) or enter `*` temporarily.
5. Tap **Apply** and wait 2–4 minutes for the Docker image to build and pass `/api/health`.
6. Copy your live Render URL (for example: `https://clipfetch-api.onrender.com`).
7. Verify it by visiting `https://YOUR-RENDER-URL.onrender.com/api/health` in your phone browser — you should see `"status": "ok"`, `"ytDlpAvailable": true`, and `"ffmpegAvailable": true`.

### Step 3 — Deploy Frontend on Vercel (Free Tier)
1. Open [vercel.com/new](https://vercel.com/new) in Chrome on your Android phone and sign in with GitHub.
2. Import your `ClipFetch` GitHub repository.
3. Under **Root Directory**, tap **Edit** and select `frontend` (optional — root `/vercel.json` also builds `frontend` automatically if left blank).
4. Expand **Environment Variables** and add:
   - **Name**: `VITE_API_BASE_URL`
   - **Value**: `https://YOUR-RENDER-URL.onrender.com` *(exact URL from Step 2, no trailing slash)*
5. Tap **Deploy** and wait ~1 minute. Copy your live Vercel URL (for example: `https://clipfetch.vercel.app`).

### Step 4 — Lock CORS to Your Vercel Domain
1. Go back to your Render dashboard -> **clipfetch-api** -> **Environment**.
2. Set `CORS_ORIGIN` to your exact Vercel URL (`https://clipfetch.vercel.app`).
3. Tap **Save Changes** — Render automatically redeploys with strict CORS enabled.

---

## Final Testing & Deployment Checklist

- [ ] Open `https://YOUR-RENDER-URL.onrender.com/api/health` and confirm `ytDlpAvailable: true` and `ffmpegAvailable: true`.
- [ ] Open your Vercel website URL on your Android phone and confirm the top-right status badge shows **API Online** (green dot).
- [ ] Paste a public TikTok, Facebook, or Instagram link and verify the matching platform pill highlights automatically.
- [ ] Tap **Download** and confirm the video preview card displays thumbnail, title, duration, and available quality options.
- [ ] Select a quality and tap **Save Video** — verify progress updates and the MP4 saves to your phone's Downloads folder.
- [ ] Test an invalid or unsupported URL (e.g. `https://example.com`) and confirm a clear error message is shown.
- [ ] Verify Recent Activity logs your download locally and clears properly when tapping **Clear All**.
- [ ] Verify Footer links (About, Privacy Policy, Terms, Contact) open cleanly without horizontal scrolling.

---

## Legal & Platform Compliance

ClipFetch is intended strictly for personal, authorized downloads of **publicly accessible** videos. It does not bypass DRM, private accounts, authentication walls, or platform access controls.
