FROM node:24-bookworm-slim AS web
WORKDIR /web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM node:24-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/*
# yt-dlp lives in its own venv, writable by whichever user runs the container, so it can self-update.
RUN python3 -m venv /opt/ytdlp \
 && /opt/ytdlp/bin/pip install --no-cache-dir "yt-dlp[default]" \
 && chmod -R a+rwX /opt/ytdlp
WORKDIR /app/server
COPY server/package.json ./
COPY server/src ./src
COPY server/scripts ./scripts
COPY --from=web /web/dist /app/web/dist
ENV NODE_ENV=production DATA_DIR=/data VIDEOS_DIR=/videos HOME=/tmp PORT=8080 \
    YTDLP_BIN=/opt/ytdlp/bin/yt-dlp YTDLP_PYTHON=/opt/ytdlp/bin/python
RUN mkdir -p /data /videos && chmod 777 /data /videos
VOLUME ["/data", "/videos"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/index.js"]
