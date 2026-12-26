#!/bin/sh
# Remove Desktop Ultra, its settings and its data. The packages run it too.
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

rm -f /etc/systemd/system/desktop-ultra.service /usr/local/bin/desktop-ultra /etc/pam.d/desktop-ultra /etc/fstab.before-desktop-ultra
rm -rf /usr/local/share/desktop-ultra /var/lib/desktop-ultra
if grep -qs '^[^#]*/etc/desktop-ultra/shares/' /etc/fstab; then
  # network shares still mounted at startup read their password there
  find /etc/desktop-ultra -mindepth 1 -maxdepth 1 ! -name shares -exec rm -rf {} +
  echo "Kept /etc/desktop-ultra/shares: network shares in /etc/fstab use it."
else
  rm -rf /etc/desktop-ultra
fi
systemctl daemon-reload 2>/dev/null || true
echo "Desktop Ultra removed."
