#!/bin/sh
# deb: remove, or upgrade; rpm: 0 when it goes, 1 on an update
case "$1" in
  remove | 0) systemctl disable --now desktop-ultra >/dev/null 2>&1 || true ;;
esac
