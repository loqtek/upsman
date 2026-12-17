#!/bin/sh
set -e

DATA="${UPSMAN_DATA_DIR:-/data}"

# Runtime directories NUT expects (normally created by systemd-tmpfiles on a host)
mkdir -p "$DATA" /run/nut /var/run/nut /etc/nut
chmod 0770 /run/nut

# upsman's SSH key and config live in the data volume so they survive upgrades.
# Linking /root/.ssh makes plain `ssh host` in user scripts use them.
mkdir -p "$DATA/ssh"
chmod 0700 "$DATA/ssh"
if [ ! -L /root/.ssh ]; then
  rm -rf /root/.ssh
  ln -s "$DATA/ssh" /root/.ssh
fi

exec "$@"
