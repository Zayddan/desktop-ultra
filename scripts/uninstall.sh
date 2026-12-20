#!/bin/sh
# Remove Desktop Ultra. Keeps its data (/var/lib/desktop-ultra) and settings
# (/etc/desktop-ultra) unless --purge.
set -eu
[ "$(id -u)" -eq 0 ] || { echo "Run as root (sudo)." >&2; exit 1; }
SHARE=/usr/local/share/desktop-ultra
systemctl disable --now desktop-ultra 2>/dev/null || true

if [ -f "$SHARE/firewall" ]; then
  while read -r tool port; do
    case "$port" in *[!0-9]*|"") continue ;; esac
    case "$tool" in
      firewalld) firewall-cmd --permanent --remove-port="$port/tcp" >/dev/null 2>&1 && firewall-cmd --reload >/dev/null 2>&1 || true ;;
      ufw) ufw delete allow "$port/tcp" >/dev/null 2>&1 || true ;;
      ufw-docker) ufw delete allow from 172.16.0.0/12 to any port "$port" proto tcp >/dev/null 2>&1 || true ;;
      *) continue ;;
    esac
    echo "Closed port $port/tcp ($tool)."
  done < "$SHARE/firewall"
fi

rm -f /etc/systemd/system/desktop-ultra.service /usr/local/bin/desktop-ultra /etc/pam.d/desktop-ultra
rm -rf "$SHARE"
systemctl daemon-reload
if [ "${1:-}" = "--purge" ]; then rm -rf /var/lib/desktop-ultra /etc/desktop-ultra; fi
echo "Desktop Ultra removed."
