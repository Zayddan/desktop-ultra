# A distribution as a server has it: systemd, sudo, an administrator who signs
# in with a password. Used by scripts/test-distros.sh.
ARG BASE
FROM ${BASE}
RUN set -e; \
  if command -v apt-get >/dev/null; then \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends systemd systemd-sysv dbus sudo curl ca-certificates procps passwd; \
  else \
    dnf install -y systemd sudo procps-ng passwd shadow-utils tar gzip hostname; \
    command -v curl >/dev/null || dnf install -y curl; \
  fi; \
  systemctl mask getty.target console-getty.service systemd-udevd.service systemd-udev-trigger.service \
    systemd-firstboot.service systemd-logind.service; \
  group=sudo; getent group sudo >/dev/null || group=wheel; \
  useradd -m -s /bin/bash -G "$group" tester; \
  echo 'tester:Test-pass-1' | chpasswd
ENV container=docker
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
