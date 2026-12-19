# RRE Tally - web server for browsers and desktop clients (see docs/HOSTING.md).
# The data is NOT in this container: it lives in PostgreSQL (DATABASE_URL).
FROM node:24-bookworm-slim

# Install Headless Chromium + fonts (for direct server-side PDF exports with ₹ support)
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-core ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

# dependencies first (cached between builds); dev tools (electron, test database, css builder) are not installed
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

# listen on all interfaces inside the container; Caddy / hosting proxy handles HTTPS in front
ENV HOST=0.0.0.0 \
    PORT=4000 \
    RRE_TRUST_PROXY=1 \
    RRE_ENFORCE_AUTH=1 \
    RRE_DB=postgres \
    RRE_CHROME_PATH=/usr/bin/chromium

EXPOSE 4000
# scratch space only (logs, temporary files): business data is in PostgreSQL, so losing this folder on a redeploy loses nothing
RUN mkdir -p /app/data/backups /app/backups && chown -R node:node /app/data /app/backups
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
