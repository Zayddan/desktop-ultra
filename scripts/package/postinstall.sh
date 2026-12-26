#!/bin/sh
# deb: configure [OLD-VERSION]; rpm: 1 on a first install, 2 on an update
set -e
first=no
case "$1" in
  configure) [ -n "${2:-}" ] || first=yes ;;
  1) first=yes ;;
  2) ;;
  *) exit 0 ;;
esac

# installed by install.sh before: the package takes over. Its unit in /etc
# would otherwise hide the package's. Settings and data stay.
if [ -e /etc/systemd/system/desktop-ultra.service ] && [ -e /usr/local/bin/desktop-ultra ]; then
  systemctl disable desktop-ultra >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/desktop-ultra.service /usr/local/bin/desktop-ultra
  # not the whole folder: apps installed for every account are in it, and the
  # list of opened ports, to close them when uninstalling
  rm -rf /usr/local/share/desktop-ultra/proxy
  rm -f /usr/local/share/desktop-ultra/uninstall.sh
  rmdir /usr/local/share/desktop-ultra 2>/dev/null || true
  first=yes
fi

# missing: new here, or uninstalled before (dpkg may still give an old version)
if [ ! -e /etc/pam.d/desktop-ultra ]; then
  install -m 0644 /usr/share/desktop-ultra/pam /etc/pam.d/desktop-ultra
  first=yes
fi

[ ! -d /run/systemd/system ] || systemctl daemon-reload
if [ "$first" = yes ]; then
  systemctl enable desktop-ultra >/dev/null 2>&1 || true
  [ ! -d /run/systemd/system ] || systemctl restart desktop-ultra || true
  [ -e /etc/desktop-ultra/config.json ] ||
    echo "Desktop Ultra listens on https://<this server>:8443. Sign in with a Linux account."
elif [ -d /run/systemd/system ]; then
  systemctl try-restart desktop-ultra || true
fi
