# The public site's monitor (README.md): monitor/run.ts, with Playwright and the
# Chromium it drives. Built from e2e/ by .github/workflows/monitor-publish.yml:
#
#   docker build -f monitor/Dockerfile .
#
# The base image is pinned by digest as well as tag; Renovate bumps both together.
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# The browser package-lock.json's Playwright wants, where any user can read it.
# Only the headless shell, which is what the tests run in.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/*

COPY tsconfig.json playwright.monitor.config.ts ./
COPY tests/ tests/
COPY monitor/ monitor/

# It writes only to /tmp, so the root filesystem can be read-only.
ENV HOME=/tmp
USER 65532:65532

ENTRYPOINT ["node", "monitor/run.ts"]
