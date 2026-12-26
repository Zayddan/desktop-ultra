#!/usr/bin/env bash
# Install, update, use and uninstall a build on each supported distribution.
#
#   docker buildx build --target release --build-arg VERSION=0.0.0-test --output release .
#   scripts/test-distros.sh release              every distribution below
#   scripts/test-distros.sh release debian:13    only this one
#
# Each runs in a privileged container with its own systemd. The containers
# are removed at the end, unless KEEP=1.
set -euo pipefail

DISTROS=(debian:12 debian:13 ubuntu:20.04 ubuntu:22.04 ubuntu:24.04 ubuntu:26.04 fedora:latest almalinux:8 almalinux:9 almalinux:10)
AT_ONCE="${AT_ONCE:-3}"

# Git Bash on Windows: Docker wants C:/..., and paths inside the containers left alone
export MSYS_NO_PATHCONV=1
folder() { (cd "$1" && { pwd -W 2>/dev/null || pwd; }); }

ROOT="$(folder "$(dirname "$0")/..")"
[ $# -ge 1 ] && [ -f "$1/desktop-ultra" ] || { echo "usage: $0 BUNDLE-DIR [IMAGE...]" >&2; exit 2; }
BUNDLE="$(folder "$1")"
shift
[ $# -eq 0 ] || DISTROS=("$@")

LOGS="$(mktemp -d)"
RUN="du-distro-$$"
cleanup() {
  [ -n "${KEEP:-}" ] || docker ps -aq --filter "label=desktop-ultra.test=$RUN" | xargs -r docker rm -f -v >/dev/null 2>&1 || true
  rm -rf "$LOGS"
}
trap cleanup EXIT

slug() { printf '%s' "$1" | tr -c 'a-z0-9' '-'; }

try() {
  local image="$1" name tag
  name="$RUN-$(slug "$1")" tag="desktop-ultra-distro:$(slug "$1")"
  docker build -q --build-arg "BASE=$image" -t "$tag" "$ROOT/docker/distros" &&
    docker run -d --name "$name" --label "desktop-ultra.test=$RUN" --privileged --cgroupns=private \
      --tmpfs /run --tmpfs /run/lock "$tag" &&
    docker cp -q "$BUNDLE/." "$name:/opt/bundle" &&
    docker cp -q "$ROOT/docker/distros/check.sh" "$name:/opt/check.sh" &&
    docker exec "$name" sh -c 'chmod -R +x /opt/bundle/desktop-ultra /opt/bundle/*.sh
      exec sh /opt/check.sh /opt/bundle "$(/opt/bundle/desktop-ultra -version | awk "{print \$NF}")"'
}

for image in "${DISTROS[@]}"; do
  while [ "$(jobs -rp | wc -l)" -ge "$AT_ONCE" ]; do sleep 1; done
  (
    start=$SECONDS
    if try "$image" > "$LOGS/$(slug "$image")" 2>&1; then
      echo "passed  $image ($((SECONDS - start)) s)"
    else
      echo "FAILED  $image"
      touch "$LOGS/failed"
    fi
  ) &
done
wait

for image in "${DISTROS[@]}"; do
  log="$LOGS/$(slug "$image")"
  if ! tail -n 1 "$log" | grep -qx PASSED; then
    printf '\n==== %s ====\n' "$image"
    tail -n 80 "$log"
  fi
done
[ ! -e "$LOGS/failed" ]
