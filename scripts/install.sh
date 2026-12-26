#!/bin/sh
# Install or update Desktop Ultra.
#
#   curl -fsSL https://github.com/Zayddan/desktop-ultra/releases/latest/download/install.sh | sudo sh
#
# The first time, it asks how people will reach the desktop; run again, it
# updates Desktop Ultra and keeps its settings. Everything it asks can be
# changed later in the Settings app.
#
# Also runs from a release folder (sudo ./install.sh) or from the repository
# after a release build (sudo scripts/install.sh, or with a binary's path).
#
# Without questions (environment variables):
#   DU_YES=1               take the defaults, ask nothing
#   DU_VERSION=1.2.0       a given release instead of the latest
#   DU_PORT=8443           the port Desktop Ultra listens on
#   DU_PUBLIC_URL=https://desktop.example.com
#                          behind a reverse proxy serving that address
#   DU_PROXY=host|docker   where that proxy runs (default host)
#   DU_RECONFIGURE=1       ask again (or apply DU_*) on an existing install
set -eu

REPO=Zayddan/desktop-ultra
CONFIG=/etc/desktop-ultra/config.json
BIN=/usr/local/bin/desktop-ultra
SHARE=/usr/local/share/desktop-ultra
# The key that signs releases (minisign), filled in by the Release workflow.
PUBKEY=""

say() { printf '%s\n' "$*"; }
step() { printf '==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run it as root: curl -fsSL … | sudo sh"
command -v systemctl >/dev/null && [ -d /run/systemd/system ] || die "Desktop Ultra needs systemd."

if [ -e /usr/bin/desktop-ultra ]; then
  die "Desktop Ultra was installed here from a package. Update it with: desktop-ultra update"
fi

TTY=no
if [ -z "${DU_YES:-}" ] && (exec </dev/tty) 2>/dev/null; then TTY=yes; fi
ask() {
  printf '%s' "$1" >/dev/tty
  read -r answer </dev/tty || answer=""
  [ -n "$answer" ] || answer="$2"
}

# ---- the files to install: next to this script, or downloaded ----
WORK=""
cleanup() { [ -z "$WORK" ] || rm -rf "$WORK"; }
trap cleanup EXIT INT TERM

DIR=""
case "$0" in */*) [ -f "$0" ] && DIR="$(cd "$(dirname "$0")" && pwd)" ;; esac
HERE=""
BIN_SRC=""
if [ $# -ge 1 ]; then
  BIN_SRC="$1"
  HERE="$(cd "$DIR/.." && pwd)"
elif [ -n "$DIR" ] && [ -f "$DIR/desktop-ultra" ] && [ -d "$DIR/packaging" ]; then
  HERE="$DIR"; BIN_SRC="$DIR/desktop-ultra"
elif [ -n "$DIR" ] && [ -f "$DIR/../release/desktop-ultra" ] && [ -d "$DIR/../packaging" ]; then
  HERE="$(cd "$DIR/.." && pwd)"; BIN_SRC="$HERE/release/desktop-ultra"
else
  case "$(uname -m)" in
    x86_64 | amd64) ARCH=amd64 ;;
    aarch64 | arm64) ARCH=arm64 ;;
    *) die "no release is built for $(uname -m)" ;;
  esac
  if [ -n "${DU_VERSION:-}" ]; then
    BASE="https://github.com/$REPO/releases/download/v${DU_VERSION#v}"
  else
    BASE="https://github.com/$REPO/releases/latest/download"
  fi
  if command -v curl >/dev/null; then fetch() { curl -fsSL -o "$2" "$1"; }
  elif command -v wget >/dev/null; then fetch() { wget -q -O "$2" "$1"; }
  else die "curl or wget is needed to download Desktop Ultra"
  fi
  if command -v sha256sum >/dev/null; then sha() { sha256sum "$1" | cut -d' ' -f1; }
  elif command -v shasum >/dev/null; then sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
  else die "sha256sum is needed to check the download"
  fi
  NAME="desktop-ultra-linux-$ARCH.tar.gz"
  WORK="$(mktemp -d)"
  step "Downloading $NAME"
  fetch "$BASE/SHA256SUMS" "$WORK/SHA256SUMS" || die "couldn't download $BASE/SHA256SUMS"
  fetch "$BASE/SHA256SUMS.minisig" "$WORK/SHA256SUMS.minisig" || die "the release isn't signed (no SHA256SUMS.minisig): nothing was installed"
  SIGNED=""
  if [ -n "$PUBKEY" ] && command -v minisign >/dev/null; then
    SIGNED="$(minisign -V -P "$PUBKEY" -m "$WORK/SHA256SUMS" -x "$WORK/SHA256SUMS.minisig" 2>/dev/null | sed -n 's/^Trusted comment: //p')"
    # empty when minisign refuses it (a pipe keeps sed's status, not minisign's)
    [ -n "$SIGNED" ] || die "bad signature on SHA256SUMS: nothing was installed"
    step "Signature verified"
  else
    say "    (minisign isn't installed: only the checksum is checked; updates check the signature)"
  fi
  fetch "$BASE/$NAME" "$WORK/$NAME" || die "couldn't download $BASE/$NAME"
  WANT="$(awk -v n="$NAME" '$2 == n || $2 == "*" n { print $1 }' "$WORK/SHA256SUMS")"
  [ -n "$WANT" ] || die "SHA256SUMS doesn't list $NAME"
  [ "$(sha "$WORK/$NAME")" = "$WANT" ] || die "the download doesn't match its SHA-256: nothing was installed"
  mkdir "$WORK/release"
  tar -xzf "$WORK/$NAME" -C "$WORK/release"
  HERE="$WORK/release"; BIN_SRC="$HERE/desktop-ultra"
fi
[ -f "$BIN_SRC" ] || die "binary not found: $BIN_SRC (build one: docker buildx build --target release --output release .)"
[ -d "$HERE/packaging" ] || die "packaging/ not found next to the binary"

NEW="$("$BIN_SRC" -version 2>/dev/null | awk "{print \$NF}")"
if [ -n "${SIGNED:-}" ] && [ "$SIGNED" != "desktop-ultra $NEW" ]; then
  die "the signature is for $SIGNED, not desktop-ultra $NEW: nothing was installed"
fi
# an older signed release published under a newer tag would pass the checks above
if [ -n "${BASE:-}" ] && [ -n "${DU_VERSION:-}" ] && [ "$NEW" != "${DU_VERSION#v}" ]; then
  die "version ${DU_VERSION#v} was asked for, but the download holds $NEW: nothing was installed"
fi
OLD=""
if [ -x "$BIN" ]; then OLD="$("$BIN" -version 2>/dev/null | awk "{print \$NF}")"; fi

# ---- settings: kept on an update, asked (or taken from DU_*) the first time ----
CONFIGURE=yes
if [ -f "$CONFIG" ] && [ -z "${DU_RECONFIGURE:-}${DU_PORT:-}${DU_PUBLIC_URL:-}${DU_PROXY:-}" ]; then CONFIGURE=no; fi
PORT="${DU_PORT:-8443}"
PUBLIC_URL="${DU_PUBLIC_URL:-}"
PROXY="${DU_PROXY:-host}"

if [ "$CONFIGURE" = yes ] && [ "$TTY" = yes ] && [ -z "${DU_PORT:-}${DU_PUBLIC_URL:-}${DU_PROXY:-}" ]; then
  say ""
  say "Desktop Ultra $NEW"
  say ""
  say "How will people open it?"
  say "  1) Directly, at https://<this server>:8443, with a self-signed certificate"
  say "     (to try it, or on a local network)"
  say "  2) Through a reverse proxy on this server (nginx, Caddy…) with a domain name"
  say "     (recommended: a real certificate, and passkeys work)"
  say "  3) Through a reverse proxy in a Docker container"
  say "     (Nginx Proxy Manager, Traefik, nginx or Caddy in Docker)"
  ask "Choice [1]: " 1
  case "$answer" in
    1) ;;
    2) PROXY=host ;;
    3) PROXY=docker ;;
    *) die "answer 1, 2 or 3" ;;
  esac
  if [ "$answer" != 1 ]; then
    ask "Domain name (desktop.example.com): " ""
    [ -n "$answer" ] || die "a domain name is needed behind a proxy"
    case "$answer" in https://* | http://*) PUBLIC_URL="$answer" ;; *) PUBLIC_URL="https://$answer" ;; esac
  fi
  ask "Port Desktop Ultra listens on [8443]: " 8443
  PORT="$answer"
  say ""
fi

case "$PORT" in *[!0-9]* | "") die "the port must be a number" ;; esac
CONFIG_JSON="{ \"listen\": \":$PORT\" }"
LISTEN=":$PORT"
if [ -n "$PUBLIC_URL" ]; then
  case "$PUBLIC_URL" in
    https://*) ;;
    http://*) say "warning: $PUBLIC_URL is not https://: cookies won't be Secure and passkeys won't work." >&2 ;;
    *) die "the public address must start with https://" ;;
  esac
  case "$PUBLIC_URL" in *[!A-Za-z0-9:/._-]*) die "unexpected characters in $PUBLIC_URL" ;; esac
  PUBLIC_URL="${PUBLIC_URL%/}"
  case "$PROXY" in
    host)
      LISTEN="127.0.0.1:$PORT"
      CONFIG_JSON="{ \"listen\": \"$LISTEN\", \"publicUrl\": \"$PUBLIC_URL\", \"behindProxy\": true, \"trustedProxies\": \"127.0.0.1,::1\" }"
      ;;
    docker)
      BRIDGE="$(ip -4 -o addr show docker0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1)"
      BRIDGE="${BRIDGE:-172.17.0.1}"
      LISTEN="$BRIDGE:$PORT"
      CONFIG_JSON="{ \"listen\": \"$LISTEN\", \"publicUrl\": \"$PUBLIC_URL\", \"behindProxy\": true, \"trustedProxies\": \"docker\" }"
      ;;
    *) die "DU_PROXY must be host or docker" ;;
  esac
fi

# ---- install ----
if [ -z "$OLD" ]; then step "Installing Desktop Ultra $NEW"
elif [ "$OLD" = "$NEW" ]; then step "Reinstalling Desktop Ultra $NEW"
else step "Updating Desktop Ultra $OLD → $NEW"; fi

# a running binary can't be written over: put the new one next to it, then rename
install -m 0755 "$BIN_SRC" "$BIN.new"
mv -f "$BIN.new" "$BIN"

PAMF=/etc/pam.d/desktop-ultra
if [ -e /etc/pam.d/common-auth ]; then pam="pam-debian"
elif [ -e /etc/pam.d/password-auth ]; then pam="pam-redhat"
else pam="pam-generic"
fi
if [ ! -e "$PAMF" ]; then
  install -m 0644 "$HERE/packaging/$pam" "$PAMF"
  step "PAM service $PAMF ($pam)"
elif head -n 1 "$PAMF" | grep -q '^# PAM configuration for desktop-ultra' &&
  ! grep -q -e '^[[:space:]]*session' -e 'common-session' "$PAMF"; then
  # ours, from before sessions were opened: add that stage, keep the rest
  grep -e '^session' -e '^@include common-session' "$HERE/packaging/$pam" >> "$PAMF"
  step "PAM service $PAMF: session stage added"
fi

if [ "$CONFIGURE" = yes ]; then
  step "Settings: $CONFIG"
  mkdir -p /etc/desktop-ultra
  printf '%s\n' "$CONFIG_JSON" > "$CONFIG.tmp"
  chmod 0644 "$CONFIG.tmp"
  mv "$CONFIG.tmp" "$CONFIG"
  rm -f "$CONFIG.prev" "$CONFIG.pending"
fi

mkdir -p "$SHARE"
rm -rf "$SHARE/proxy"
if [ -d "$HERE/packaging/proxy" ]; then cp -r "$HERE/packaging/proxy" "$SHARE/proxy"; fi
if [ -f "$HERE/uninstall.sh" ]; then install -m 0755 "$HERE/uninstall.sh" "$SHARE/uninstall.sh"
elif [ -f "$HERE/scripts/uninstall.sh" ]; then install -m 0755 "$HERE/scripts/uninstall.sh" "$SHARE/uninstall.sh"
fi

install -m 0644 "$HERE/packaging/desktop-ultra.service" /etc/systemd/system/desktop-ultra.service
systemctl daemon-reload
systemctl enable desktop-ultra >/dev/null 2>&1
systemctl restart desktop-ultra

if [ "$CONFIGURE" = no ]; then
  say ""
  if [ -n "$OLD" ] && [ "$OLD" != "$NEW" ]; then
    say "Desktop Ultra was updated to $NEW and restarted with its settings."
  else
    say "Desktop Ultra $NEW was reinstalled and restarted with its settings."
  fi
  exit 0
fi

if [ -z "$PUBLIC_URL" ]; then
  if command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
    step "Opening port $PORT/tcp in firewalld"
    firewall-cmd --permanent --add-port="$PORT/tcp" >/dev/null && firewall-cmd --reload >/dev/null
    echo "firewalld $PORT" >> "$SHARE/firewall"
  elif command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
    step "Opening port $PORT/tcp in ufw"
    ufw allow "$PORT/tcp" >/dev/null
    echo "ufw $PORT" >> "$SHARE/firewall"
  fi
elif [ "$PROXY" = docker ] && command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
  step "Allowing Docker networks to reach port $PORT/tcp in ufw"
  ufw allow from 172.16.0.0/12 to any port "$PORT" proto tcp >/dev/null
  echo "ufw-docker $PORT" >> "$SHARE/firewall"
fi

say ""
if [ -n "$PUBLIC_URL" ]; then
  say "Desktop Ultra is running behind your reverse proxy: $PUBLIC_URL"
  say "It listens on $LISTEN and refuses every connection that doesn't come from the proxy."
  say "Point the proxy at http://$LISTEN (WebSockets on, Host and X-Forwarded-For passed on)."
  say "Ready-made configurations: $SHARE/proxy/"
  if [ "$PROXY" = docker ]; then
    say "  Nginx Proxy Manager: scheme http, host $BRIDGE, port $PORT, Websockets Support on."
    say "  nginx: nginx-docker.conf    Traefik: traefik.yml    Caddy: Caddyfile"
  else
    say "  nginx: nginx.conf    Caddy: Caddyfile"
  fi
else
  IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
  say "Desktop Ultra is running: https://${IP:-<server-ip>}:$PORT"
  say "Its certificate is self-signed; the fingerprint is in: journalctl -u desktop-ultra"
fi
say "Sign in with a Linux account. Accounts without a password: ssh in and run desktop-ultra login."
say "Change these settings in the Settings app. Update: run this installer again, or Software Update."
say "Uninstall: sudo $SHARE/uninstall.sh [--purge]"
