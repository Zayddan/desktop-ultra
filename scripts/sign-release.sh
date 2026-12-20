#!/bin/sh
# Sign a release drafted by the Release workflow, then publish it.
#
#   scripts/sign-release.sh v0.2.0
#
# Run it on your own machine: the signing key stays there (in your password
# manager), so even someone holding the GitHub account can't ship an update.
# Needs gh (signed in), minisign, and the secret key: paste it when asked, or
# point MINISIGN_KEY at the key file. minisign then asks for its password.
set -eu

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
step() { printf '==> %s\n' "$*"; }

TAG="${1:-}"
case "$TAG" in v[0-9]*.[0-9]*.[0-9]*) ;; *) die "usage: scripts/sign-release.sh v1.2.3" ;; esac
VERSION="${TAG#v}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PUB="$ROOT/internal/selfupdate/minisign.pub"

command -v gh >/dev/null || die "gh is needed (https://cli.github.com)"
command -v minisign >/dev/null || die "minisign is needed: brew install minisign, winget install jedisct1.minisign, or apt install minisign"
if command -v sha256sum >/dev/null; then sha() { sha256sum "$1" | cut -d' ' -f1; }
else sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
fi
KEYLINE="$(grep -v -e '^untrusted comment:' -e '^#' -e '^$' "$PUB" | tail -n 1)"
[ -n "$KEYLINE" ] || die "$PUB has no public key yet"
[ "$(printf '%s' "$KEYLINE" | base64 -d 2>/dev/null | head -c 2)" = Ed ] ||
  die "$PUB isn't an Ed25519 key: servers couldn't check it. Make the pair with minisign -G -E"

REPO="$(cd "$ROOT" && gh repo view --json nameWithOwner -q .nameWithOwner)" || die "run it from a clone of the repository"
[ "$(gh release view "$TAG" -R "$REPO" --json isDraft -q .isDraft)" = true ] || die "$TAG isn't a draft release (already published?)"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT INT TERM
step "Downloading the draft $TAG"
gh release download "$TAG" -R "$REPO" --dir "$WORK" --pattern 'desktop-ultra-linux-*.tar.gz' --pattern SHA256SUMS --pattern install.sh
cd "$WORK"

# sign only what is really in the release: every file listed, and matching
step "Checking SHA256SUMS against the files"
for f in desktop-ultra-linux-*.tar.gz install.sh; do
  want="$(awk -v n="$f" '$2 == n || $2 == "*" n { print $1 }' SHA256SUMS)"
  [ -n "$want" ] || die "SHA256SUMS doesn't list $f"
  [ "$(sha "$f")" = "$want" ] || die "$f doesn't match SHA256SUMS"
done
grep -q "^PUBKEY=\"$KEYLINE\"\$" install.sh || die "install.sh doesn't carry the key in $PUB"

KEY="${MINISIGN_KEY:-}"
if [ -z "$KEY" ]; then
  KEY="$WORK/secret.key"
  printf 'Paste the secret key from your password manager (the line starting with RW), then Enter:\n'
  line=""
  while [ -z "$line" ]; do
    IFS= read -r line || die "no key given"
    case "$line" in "untrusted comment:"*) line="" ;; esac
  done
  (umask 077 && printf 'untrusted comment: minisign encrypted secret key\n%s\n' "$line" > "$KEY")
fi

step "Signing SHA256SUMS for desktop-ultra $VERSION"
minisign -S -s "$KEY" -m SHA256SUMS -x SHA256SUMS.minisig -t "desktop-ultra $VERSION"
minisign -Vq -p "$PUB" -m SHA256SUMS -x SHA256SUMS.minisig ||
  die "this key doesn't match $PUB: nothing was published"

step "Publishing $TAG"
gh release upload "$TAG" -R "$REPO" SHA256SUMS.minisig --clobber
gh release edit "$TAG" -R "$REPO" --draft=false
step "Done: servers will be offered desktop-ultra $VERSION"
