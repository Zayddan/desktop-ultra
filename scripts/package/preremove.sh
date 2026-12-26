#!/bin/sh
# deb: remove, or upgrade; rpm: 0 when it goes, 1 on an update
case "$1" in
  remove | 0) sh /usr/share/desktop-ultra/uninstall.sh || true ;;
esac
