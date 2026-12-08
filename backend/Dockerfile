FROM node:20-bookworm-slim

# Install Python 3, FFmpeg, curl, and CA certificates required by yt-dlp
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    ffmpeg \
    curl \
    ca-certificates \
  && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp \
  && apt-get purge -y --auto-remove curl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install production Node.js dependencies
COPY package*.json ./
RUN npm install --omit=dev

# Copy backend source code
COPY server.js ./
COPY src ./src

# Prepare ephemeral temp directory owned exclusively by non-root node user
RUN mkdir -p /tmp/clipfetch-downloads && chown -R node:node /app /tmp/clipfetch-downloads && chmod 700 /tmp/clipfetch-downloads

USER node

# Verify yt-dlp and FFmpeg execute cleanly as the non-root runtime user
RUN /usr/local/bin/yt-dlp --version && ffmpeg -version

ENV NODE_ENV=production
ENV PORT=10000

EXPOSE 10000

CMD ["node", "server.js"]
