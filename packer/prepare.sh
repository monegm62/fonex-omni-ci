#!/usr/bin/env bash
# Runs as root inside the machine that packer builds: the product without any setting, and a first screen that says what to do.
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive
cloud-init status --wait >/dev/null || true
apt-get -qq update
apt-get -qq -y -o DPkg::Lock::Timeout=600 upgrade >/dev/null
apt-get -qq -y -o DPkg::Lock::Timeout=600 install qemu-guest-agent open-vm-tools >/dev/null

mkdir /var/tmp/package
tar -C /var/tmp/package --no-same-owner -xf /var/tmp/package.tar
rm -f /var/tmp/package.tar
bash /var/tmp/package/*/install.sh --prepare
rm -rf /var/tmp/package

# The person at the console. The password is written in the guide, so it opens nothing from the network (SSH asks for a key),
# and it must be changed at the first sign-in.
useradd --create-home --shell /bin/bash --groups sudo fonex-admin
echo 'fonex-admin:fonex-omni' | chpasswd
chage -d 0 fonex-admin
install -m 644 /var/tmp/files/ssh.conf /etc/ssh/sshd_config.d/10-fonex.conf
install -m 600 /var/tmp/files/network.yaml /etc/netplan/90-fonex.yaml
install -m 644 /var/tmp/files/issue /etc/issue
install -m 644 /var/tmp/files/fonex-hostkeys.service /etc/systemd/system/fonex-hostkeys.service
systemctl enable fonex-hostkeys.service
install -m 700 /var/tmp/files/clean.sh /root/clean.sh
rm -rf /var/tmp/files
