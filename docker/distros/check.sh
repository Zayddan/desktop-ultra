#!/bin/sh
# Runs inside a distribution, as root (see scripts/test-distros.sh):
#   check.sh BUNDLE-DIR VERSION
# installs the latest release the way the README says, updates it to the
# bundle, tries what differs from one distribution to another, uninstalls,
# then installs the bundle on a clean system. The same with its package, over
# the installer's files, then alone.
set -u
BUNDLE="$1" VERSION="$2"
URL=https://localhost:8443
JAR="$(mktemp)"
OUT="$(mktemp)"

ok() { printf 'ok    %s\n' "$*"; }
fail() {
  printf 'FAIL  %s\n' "$*"
  [ ! -s "$OUT" ] || { head -c 1500 "$OUT"; echo; }
  journalctl -u desktop-ultra --no-pager -n 25 2>/dev/null
  exit 1
}

# call METHOD PATH [JSON]: the answer in $OUT, its status in $STATUS
call() {
  if [ $# -ge 3 ]; then set -- "$1" "$2" --data-raw "$3"; fi
  method="$1" path="$2"; shift 2
  STATUS="$(curl -ks -m 60 -o "$OUT" -w '%{http_code}' -X "$method" -b "$JAR" -c "$JAR" \
    -H 'X-Desktop-Ultra: 1' -H 'Content-Type: application/json' "$@" "$URL$path")"
}
# want NAME STATUS [TEXT]: what the last call must have answered
want() {
  [ "$STATUS" = "$2" ] || fail "$1: status $STATUS, not $2"
  [ $# -lt 3 ] || grep -q -- "$3" "$OUT" || fail "$1: no $3 in the answer"
  ok "$1"
}
# until SECONDS COMMAND...
until_ok() {
  left="$1"; shift
  while ! "$@" >/dev/null 2>&1; do
    left=$((left - 1))
    [ "$left" -gt 0 ] || return 1
    sleep 1
  done
}
answers() { curl -ksf -m 3 -H 'X-Desktop-Ultra: 1' "$URL/api/hello"; }
sign_in() {
  until_ok 30 answers || fail "$1: the service doesn't answer"
  : > "$JAR"
  call POST /api/login '{"username":"tester","password":"Test-pass-1"}'
  want "$1: sign in" 200 '"name":"tester"'
}
installed() { /usr/local/bin/desktop-ultra -version | awk '{print $NF}'; }

# a container's systemd may stay "degraded": what matters is that it is up
until_ok 60 sh -c 'systemctl is-system-running | grep -qE "running|degraded"' || fail "systemd didn't start"

# ---- the latest release, from GitHub ----
curl -fsSL https://github.com/Zayddan/desktop-ultra/releases/latest/download/install.sh | DU_YES=1 sh > "$OUT" 2>&1 ||
  fail "install the latest release"
OLD="$(installed)"
ok "install the latest release ($OLD)"
sign_in "$OLD"
call PUT /api/prefs/test '{"kept":"across-the-update"}'
want "$OLD: save a preference" 200

# a setting changed since: an update must keep it
sed -i 's/{/{ "idleTimeoutMinutes": 77,/' /etc/desktop-ultra/config.json
BEFORE="$(cat /etc/desktop-ultra/config.json)"

# ---- the update: what `desktop-ultra update` runs, once downloaded ----
DU_YES=1 "$BUNDLE/install.sh" > "$OUT" 2>&1 || fail "update to $VERSION"
[ "$(installed)" = "$VERSION" ] || fail "update: $(installed) is installed, not $VERSION"
ok "update $OLD to $VERSION"
[ "$(cat /etc/desktop-ultra/config.json)" = "$BEFORE" ] || fail "the update changed the settings"
ok "settings kept"
sign_in "$VERSION"
call GET /api/session
want "running version" 200 "\"version\":\"$VERSION\""
call GET /api/prefs/test
want "preferences kept" 200 across-the-update

# ---- what depends on the distribution ----
call GET /api/sys/services
want "list the services" 200 desktop-ultra.service
call GET /api/sys/packages
want "list the packages" 200 '"name":"sudo"'
call GET '/api/fs/list?path=/home/tester'
want "list the home folder" 200
call POST /api/sys/services/desktop-ultra.service/restart
want "an admin action asks for the password" 403 admin_required
call POST /api/admin/unlock '{"password":"wrong"}'
want "a wrong password is refused" 403 bad_password
call POST /api/admin/unlock '{"password":"Test-pass-1"}'
want "administrative access (sudo)" 200 '"unlocked":true'
call GET '/api/sys/journal?unit=desktop-ultra.service&lines=50'
want "read a service's log" 200 listening
call POST /api/sys/tasks '{"id":"","name":"Distro test","user":"root","schedule":"0 4 * * *","command":"id -un > /root/task-ran"}'
want "create a scheduled task" 200 '"id"'
TASK="$(sed 's/.*"id":"\([^"]*\)".*/\1/' "$OUT")"
call POST "/api/sys/tasks/$TASK/run"
want "run it" 204
until_ok 15 grep -qx root /root/task-ran || fail "the task didn't run as root"
ok "it ran as root"
call POST "/api/sys/tasks/$TASK/delete"
want "delete it" 204

job_done() { call GET /api/sys/packages/job; grep -q '"running":false' "$OUT"; }
for kind in refresh install remove; do
  packages='["tree"]'
  [ "$kind" != refresh ] || packages='[]'
  call POST /api/sys/packages/jobs "{\"kind\":\"$kind\",\"packages\":$packages}"
  want "packages: $kind" 200
  until_ok 240 job_done || fail "packages: $kind didn't finish"
  grep -q '"success":true' "$OUT" || fail "packages: $kind failed"
  case "$kind" in
    install) [ -x /usr/bin/tree ] || fail "tree isn't installed" ;;
    remove) [ ! -e /usr/bin/tree ] || fail "tree is still installed" ;;
  esac
done
ok "packages: installed and removed one"

# ---- uninstall, then a first install ----
gone() {
  for f in /usr/local/bin/desktop-ultra /usr/bin/desktop-ultra /usr/local/share/desktop-ultra /usr/share/desktop-ultra \
    /etc/desktop-ultra /etc/pam.d/desktop-ultra /etc/systemd/system/desktop-ultra.service /etc/fstab.before-desktop-ultra \
    /usr/lib/systemd/system/desktop-ultra.service /var/lib/desktop-ultra /run/desktop-ultra /run/desktop-ultra-login.sock; do
    [ ! -e "$f" ] || fail "$1 left $f"
  done
}
touch /etc/fstab.before-desktop-ultra
/usr/local/share/desktop-ultra/uninstall.sh > "$OUT" 2>&1 || fail "uninstall"
gone uninstall
ok "uninstall"
DU_YES=1 "$BUNDLE/install.sh" > "$OUT" 2>&1 || fail "install on a clean system"
ok "install on a clean system"
until_ok 30 answers || fail "the service doesn't answer"
call POST /api/login '{"username":"tester","password":"wrong"}'
want "a wrong password doesn't sign in" 401
sign_in "clean install"
[ "$(systemctl is-enabled desktop-ultra)" = enabled ] || fail "it won't start with the server"
ok "starts with the server"

# ---- the package, in place of what the installer put ----
if command -v dpkg >/dev/null; then
  PKG="$(ls "$BUNDLE"/*.deb)"
  pkg() { DEBIAN_FRONTEND=noninteractive apt-get "$@"; }
else
  PKG="$(ls "$BUNDLE"/*.rpm)"
  pkg() { dnf "$@"; }
fi
running() { [ "$(readlink "/proc/$(systemctl show -p MainPID --value desktop-ultra)/exe")" = /usr/bin/desktop-ultra ]; }
call PUT /api/prefs/test '{"kept":"across-the-package"}'
sed -i 's/{/{ "idleTimeoutMinutes": 78,/' /etc/desktop-ultra/config.json
BEFORE="$(cat /etc/desktop-ultra/config.json)"
mkdir -p /usr/local/share/desktop-ultra/apps/shared
pkg install -y "$PKG" > "$OUT" 2>&1 || fail "install the package over the installer's files"
until_ok 10 running || fail "the package's program isn't the one running"
[ -d /usr/local/share/desktop-ultra/apps/shared ] || fail "the package removed the apps installed for everyone"
for f in /usr/local/bin/desktop-ultra /usr/local/share/desktop-ultra/uninstall.sh /etc/systemd/system/desktop-ultra.service; do
  [ ! -e "$f" ] || fail "the package left $f"
done
ok "the package takes over"
[ "$(cat /etc/desktop-ultra/config.json)" = "$BEFORE" ] || fail "the package changed the settings"
sign_in "package"
call GET /api/prefs/test
want "settings and preferences kept" 200 across-the-package
[ "$(systemctl is-enabled desktop-ultra)" = enabled ] || fail "the package won't start with the server"
if DU_YES=1 "$BUNDLE/install.sh" > "$OUT" 2>&1; then fail "the installer ran over the package"; fi
grep -q "from a package" "$OUT" || fail "the installer didn't say why it stopped"
ok "the installer leaves the package alone"

PID="$(systemctl show -p MainPID --value desktop-ultra)"
if command -v dpkg >/dev/null; then pkg install -y --reinstall "$PKG" > "$OUT" 2>&1; else pkg reinstall -y "$PKG" > "$OUT" 2>&1; fi ||
  fail "reinstall the package"
[ "$(systemctl show -p MainPID --value desktop-ultra)" != "$PID" ] || fail "reinstalling the package didn't restart the service"
sign_in "package again"
[ -d /usr/local/share/desktop-ultra/apps/shared ] || fail "reinstalling the package removed the apps installed for everyone"
[ "$(cat /etc/desktop-ultra/config.json)" = "$BEFORE" ] || fail "reinstalling the package changed the settings"
ok "reinstalling keeps everything"

# a network share mounted at startup needs its password after Desktop Ultra
mkdir -p /etc/desktop-ultra/shares && touch /etc/desktop-ultra/shares/nas
echo '//nas/media /mnt/nas cifs credentials=/etc/desktop-ultra/shares/nas,nofail 0 0' >> /etc/fstab

pkg remove -y desktop-ultra > "$OUT" 2>&1 || fail "remove the package"
[ "$(find /etc/desktop-ultra -type f)" = /etc/desktop-ultra/shares/nas ] || fail "removing should keep the share's password, and only that"
ok "a mounted share keeps its password"
sed -i "/^\/\/nas\/media /d" /etc/fstab
! systemctl is-active -q desktop-ultra || fail "removing left the service running"
pkg install -y "$PKG" > "$OUT" 2>&1 || fail "install the package on a clean system"
sign_in "package on a clean system"
mkdir -p /usr/local/share/desktop-ultra/apps/shared
pkg remove -y desktop-ultra > "$OUT" 2>&1 || fail "remove the package"
gone "removing the package"
if command -v dpkg >/dev/null && dpkg -s desktop-ultra >/dev/null 2>&1; then fail "dpkg still lists the package"; fi
ok "removing the package leaves nothing"
pkg install -y "$PKG" > "$OUT" 2>&1 || fail "install the package after removing it"
sign_in "package after removing it"
echo PASSED
