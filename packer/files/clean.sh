#!/usr/bin/env bash
# The last thing on the machine that packer builds: nothing that must be different on each customer's machine stays.
# Never run it on a real server.
set -uo pipefail
id packer >/dev/null 2>&1 || { echo "this is not the machine that packer builds" >&2; exit 1; }
systemctl stop docker docker.socket containerd
rm -f /etc/ssh/ssh_host_* /etc/ssh/sshd_config.d/50-cloud-init.conf /etc/netplan/50-cloud-init.yaml /etc/sudoers.d/90-cloud-init-users
cloud-init clean --logs --seed
truncate -s 0 /etc/machine-id
rm -f /var/lib/dbus/machine-id /var/lib/systemd/random-seed
apt-get clean
rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/* /var/log/fonex-omni
journalctl --rotate --vacuum-time=1s >/dev/null 2>&1
find /var/log -type f -exec truncate -s 0 {} +
rm -f /root/.bash_history /root/clean.sh
userdel -rf packer >/dev/null 2>&1
fstrim -a
sync
poweroff
