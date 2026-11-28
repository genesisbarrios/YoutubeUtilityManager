# Hosted downloader (Railway, Render, Fly…). yt-dlp is installed into .venv and
# ffmpeg comes from npm, both by `npm ci` (scripts/setup.js). Node 22 also
# serves as yt-dlp's JavaScript runtime for YouTube's player challenges.
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm ci --omit=dev
COPY . .

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
EXPOSE 8080
CMD ["node", "server.js"]
