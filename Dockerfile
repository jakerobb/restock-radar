# Compile the web UI to static files: the LAN build the server serves, and the
# public build it publishes with the snapshot. Runs natively on the build host
# (the output is platform-independent), and the Go build below embeds both.
# Base images are pinned by digest as well as tag; Renovate bumps both together.
FROM --platform=$BUILDPLATFORM node:26.15.1@sha256:f7efbd697621b9f37c18767f5e02f116b2301818fb967b56ee7c049fa5d64be4 AS ui

WORKDIR /ui

COPY ui/package.json ui/package-lock.json ./
RUN npm ci

COPY ui/ .
# A PR preview's number (preview.yml), which the UI shows in place of its name.
# Empty for a release. Declared after npm ci so it doesn't invalidate that layer.
ARG PREVIEW_PR=""
RUN VITE_PREVIEW_PR="$PREVIEW_PR" npm run build && VITE_PREVIEW_PR="$PREVIEW_PR" npm run build:public

# Builder runs natively on the build host and cross-compiles for each target
# platform (no QEMU emulation needed for a CGO-free Go build).
FROM --platform=$BUILDPLATFORM golang:1.27.5@sha256:6d027efad34ec364b07fab03a7e27202f8be911509c6145fd7c35cdc5f251f3c AS builder

ARG TARGETOS
ARG TARGETARCH

WORKDIR /app

COPY src/go.mod .
COPY src/go.sum .
RUN go mod download

COPY src/ .
COPY --from=ui /ui/dist/ ./internal/webui/dist/
COPY --from=ui /ui/dist-public/ ./internal/webui/dist-public/

# The commit, which /health reports (internal/buildinfo). Last, so a new one
# only redoes the link.
ARG REVISION=""
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
    -ldflags="-s -w -X github.com/jakerobb/restock-radar/internal/buildinfo.Revision=$REVISION" \
    -o restock-radar "./cmd"

FROM scratch

# CA bundle for HTTPS to the UniFi store (and ntfy, if it's behind TLS).
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=builder /app/restock-radar /restock-radar

# The SQLite database lives here; mount a volume writable by 65532.
USER 65532:65532
WORKDIR /data

EXPOSE 8080

ENTRYPOINT ["/restock-radar"]
