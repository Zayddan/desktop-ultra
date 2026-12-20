#!/bin/sh
# Container entrypoint: optionally create a demo Linux account, then run CMD.
# Only for development/demo images: never ship a known password.
set -e
if [ -n "${DU_DEMO_USER:-}" ] && ! id "$DU_DEMO_USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$DU_DEMO_USER" 2>/dev/null || useradd -s /bin/bash "$DU_DEMO_USER"
  echo "$DU_DEMO_USER:${DU_DEMO_PASSWORD:-$DU_DEMO_USER}" | chpasswd
  chown "$DU_DEMO_USER:" "/home/$DU_DEMO_USER"
  echo ">> demo account: $DU_DEMO_USER / ${DU_DEMO_PASSWORD:-$DU_DEMO_USER}"
fi
# DU_DEMO_SUDO=1: the demo account may use sudo (administrative access).
if [ -n "${DU_DEMO_USER:-}" ] && [ "${DU_DEMO_SUDO:-}" = 1 ] && getent group sudo >/dev/null; then
  usermod -aG sudo "$DU_DEMO_USER"
fi
# DU_DEMO_KEYUSER=name: an account WITHOUT any password and with passwordless
# sudo, like a cloud server where you only log in with an SSH key. Sign in
# with: docker compose exec -u name backend desktop-ultra login -url ...
if [ -n "${DU_DEMO_KEYUSER:-}" ] && ! id "$DU_DEMO_KEYUSER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$DU_DEMO_KEYUSER"
  passwd -l "$DU_DEMO_KEYUSER" >/dev/null
  echo "$DU_DEMO_KEYUSER ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/$DU_DEMO_KEYUSER"
  chmod 440 "/etc/sudoers.d/$DU_DEMO_KEYUSER"
  echo ">> account without a password (simulated SSH key): $DU_DEMO_KEYUSER"
fi
exec "$@"
