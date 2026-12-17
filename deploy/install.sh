#!/usr/bin/env bash
# 管理员只在初始化或人工审查发布入口的变更后运行。CI 无权替换这里安装的程序。
set -euo pipefail
[[ $(id -u) == 0 ]]
role=${1:?relay or origin}
peer=${2:?peer Tailscale IPv4 address}
pub=${3:?CI public key file}
[[ "$peer" =~ ^100\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]]
key=$(tr -d '\r' < "$pub")
[[ $key =~ ^ssh-ed25519\ [a-zA-Z0-9+/=]+\ quicker-next-ci$ ]]
ssh-keygen -lf "$pub" >/dev/null
tailscale status --json | /usr/bin/python3 -c '
import sys,json
peer = {"relay": "ningbo", "origin": "dmit"}[sys.argv[1]]
if not any(p["HostName"] == peer and sys.argv[2] in p["TailscaleIPs"]
           for p in json.load(sys.stdin)["Peer"].values()):
    raise SystemExit("Tailscale peer mismatch")
' "$role" "$peer"

case "$role" in
  relay)
    test -x /usr/bin/socat
    user=quicker-tunnel
    rule="restrict,command=\"/usr/bin/socat -t 120 -T 300 STDIO TCP4:$peer:22,connect-timeout=10\""
    ;;
  origin)
    user=quicker-publish
    root=/opt/quicker-web-sync
    test -L "$root/current"
    cd "$(dirname "$0")"
    /usr/bin/python3 -B -m unittest discover
    install -d -o root -g root -m 0755 "$root/ci"
    exec 9>"$root/ci/deploy.lock"
    flock -n 9
    install -o root -g root -m 0644 activate.py identity.py "$root/ci/"
    cmd="/usr/bin/python3 -IB $root/ci/activate.py"
    rule="from=\"$peer\",restrict,command=\"/usr/bin/sudo -n $cmd\""
    ;;
  *) exit 2 ;;
esac

home=/var/lib/$user
if ! id "$user" >/dev/null 2>&1; then
  test ! -e "$home"
  useradd --system --no-create-home --home-dir "$home" --shell /bin/sh "$user"
fi
[[ $(getent passwd "$user" | cut -d: -f6) == "$home" ]]
[[ $(passwd -S "$user" | cut -d' ' -f2) == L ]]
[[ ! -L $home && ! -L $home/.ssh ]]
install -d -o root -g root -m 0755 "$home" "$home/.ssh"
if [[ $role == origin ]]; then
  printf '%s ALL=(root) NOPASSWD: %s\n' "$user" "$cmd" > "$root/ci/sudoers"
  visudo -cf "$root/ci/sudoers"
  install -o root -g root -m 0440 "$root/ci/sudoers" /etc/sudoers.d/quicker-publish
fi
printf '%s %s\n' "$rule" "$key" > "$home/.ssh/authorized_keys.new"
chmod 0644 "$home/.ssh/authorized_keys.new"
mv -f "$home/.ssh/authorized_keys.new" "$home/.ssh/authorized_keys"
