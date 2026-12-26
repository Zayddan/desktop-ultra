#!/bin/sh
[ ! -d /run/systemd/system ] || systemctl daemon-reload || true
# deb only: rpm has no purge
if [ "$1" = purge ]; then rm -rf /var/lib/desktop-ultra /etc/desktop-ultra; fi
