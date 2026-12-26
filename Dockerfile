# syntax=docker/dockerfile:1.7
#
# Targets:
#   release      binary + install scripts, for a native install on a server
#                docker buildx build --target release --output release .
#   packages     the same as a .deb and an .rpm
#   demo         the whole product in a container, with a demo account
#   test         go vet + go test
#   dev-backend  daemon run from source under systemd (used by compose.yaml)
#   dev-web      Vite dev server with hot reload (used by compose.yaml)
#
# Docker is only used to build and develop: in production desktop-ultra runs
# natively on the host, because it has to see the host's real accounts,
# files and shells.

ARG GO_VERSION=1.27
ARG NODE_VERSION=24
ARG DEBIAN=trixie

# ---------- UI (architecture independent: always built natively) ----------
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-${DEBIAN}-slim AS web
WORKDIR /app
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY web/ ./
RUN npm run build

# ---------- Go toolchain + PAM headers (cgo) ----------
FROM golang:${GO_VERSION}-${DEBIAN} AS go-base
RUN apt-get update \
 && apt-get install -y --no-install-recommends libpam0g-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download

FROM go-base AS test
COPY . .
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=1 go vet ./... && go test ./...

# Release binaries are linked on AlmaLinux 8 (glibc 2.28): they run on every
# distribution still supported (Debian 10+, Ubuntu 20.04+, RHEL 8+). Built on
# a newer system, they would refuse to start on older ones.
FROM golang:${GO_VERSION}-${DEBIAN} AS go-toolchain
FROM almalinux:8 AS build
RUN dnf install -y gcc pam-devel && dnf clean all
COPY --from=go-toolchain /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:$PATH GOTOOLCHAIN=local GOPATH=/go CGO_CFLAGS="-O2 -D_GNU_SOURCE" CGO_LDFLAGS="-ldl"
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
ARG VERSION=dev
COPY . .
COPY --from=web /app/dist ./web/dist
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=1 go build -trimpath -buildvcs=false \
      -ldflags "-s -w -X main.version=${VERSION}" \
      -o /out/desktop-ultra ./cmd/desktop-ultra

# ---------- release bundle (export with --output) ----------
FROM scratch AS release
COPY --from=build /out/desktop-ultra /desktop-ultra
COPY scripts/install.sh scripts/uninstall.sh /
COPY packaging/ /packaging/

# ---------- .deb and .rpm (export with --output) ----------
FROM --platform=$BUILDPLATFORM goreleaser/nfpm:v2.49.2 AS pack
ARG VERSION=0.0.0-dev TARGETARCH
WORKDIR /pkg
COPY packaging/ scripts/package/ scripts/uninstall.sh ./
COPY --from=build /out/desktop-ultra ./
RUN sed -i 's|/usr/local/bin/|/usr/bin/|' desktop-ultra.service && mkdir /out && export ARCH="$TARGETARCH" VERSION \
 && for kind in deb rpm; do nfpm package -f nfpm.yaml -p "$kind" -t "/out/desktop-ultra-linux-$ARCH.$kind" || exit 1; done

FROM scratch AS packages
COPY --from=pack /out/ /

# ---------- shared runtime bits ----------
FROM debian:${DEBIAN}-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libpam0g libpam-modules libpam-runtime ca-certificates \
      bash procps less vim-tiny nano curl \
 && rm -rf /var/lib/apt/lists/*
COPY packaging/pam-debian /etc/pam.d/desktop-ultra
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]

# ---------- demo: the real product, in a container ----------
FROM runtime AS demo
ENV DU_DEMO_USER=demo DU_DEMO_PASSWORD=demo
COPY --from=build /out/desktop-ultra /usr/local/bin/desktop-ultra
EXPOSE 8443
CMD ["desktop-ultra", "-listen", ":8443"]

# ---------- dev: backend from source, under a real systemd ----------
# systemd runs as PID 1 so Services, Logs and sudo behave as on a server.
# The daemon itself is the desktop-ultra-dev.service unit (go run /src);
# `docker compose watch` restarts that unit when Go files change.
FROM go-base AS dev-backend
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      systemd systemd-sysv dbus sudo cron procps less vim-tiny nano \
      docker.io docker-cli docker-compose \
 && rm -rf /var/lib/apt/lists/* \
 && systemctl mask systemd-firstboot.service systemd-udevd.service systemd-udev-trigger.service \
      getty.target console-getty.service systemd-logind.service
COPY packaging/pam-debian /etc/pam.d/desktop-ultra
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY --chmod=644 docker/systemd/*.service /etc/systemd/system/
COPY docker/demo-stack/compose.yaml /etc/desktop-ultra-demo/compose.yaml
RUN systemctl enable desktop-ultra-dev.service demo-heartbeat.service demo-broken.service cron.service \
      docker.service demo-containers.service
COPY . .
ENV container=docker
EXPOSE 8443
STOPSIGNAL SIGRTMIN+3
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["/lib/systemd/systemd"]

# ---------- dev: Vite with hot reload ----------
FROM node:${NODE_VERSION}-${DEBIAN}-slim AS dev-web
WORKDIR /app
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY web/ ./
EXPOSE 5173
CMD ["npx", "vite", "--host", "0.0.0.0", "--port", "5173"]
