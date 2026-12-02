FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
WORKDIR /worker
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY browser.mjs .
ENV NODE_ENV=production CHROMIUM_PATH=/usr/bin/chromium ATOMS_ISOLATED_BROWSER=1 VERIFIER_SOCKET=/ipc/preview.sock
USER node
CMD ["node","browser.mjs"]
