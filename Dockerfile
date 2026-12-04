# Client build
FROM node:22-alpine AS client-build
WORKDIR /app
COPY client/package.json client/package-lock.json ./client/
COPY client ./client
RUN npm ci --prefix client && npm run build --prefix client

# Runtime: API + static SPA
# Debian (not Alpine) so yt-dlp's browser-like connection library (curl_cffi) installs
# from a prebuilt wheel. yt-dlp reads Instagram posts; the server updates it daily.
FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && python3 -m venv /opt/ytdlp \
  && /opt/ytdlp/bin/pip install --no-cache-dir --upgrade pip "yt-dlp[default,curl-cffi]" \
  && /opt/ytdlp/bin/yt-dlp --version
ENV YTDLP_PATH=/opt/ytdlp/bin/yt-dlp \
    YTDLP_PIP=/opt/ytdlp/bin/pip
WORKDIR /app
ENV NODE_ENV=production
COPY server/package.json server/package-lock.json ./server/
RUN npm ci --prefix server --omit=dev
COPY server ./server
COPY --from=client-build /app/client/dist ./client/dist
EXPOSE 8080
ENV PORT=8080
CMD ["node", "server/index.js"]
