#!/bin/sh
# Start an already-built release on the Railway VM. Web mounts the same IPC directory read-only.
set -eu
image=${1:?browser image}; name=${2:?release container name}; ipc=${3:?private socket directory}
uid=$(id -u atoms-web); gid=$(id -g atoms-web)
install -d -m 0700 -o "$uid" -g "$gid" "$ipc"
if ! docker inspect "$name" >/dev/null 2>&1; then
  docker create --name "$name" --restart unless-stopped --init --network none --read-only \
    --cap-drop ALL --security-opt no-new-privileges --user "$uid:$gid" \
    --memory 650m --cpus 1.25 --pids-limit 160 --shm-size 96m \
    --tmpfs /tmp:rw,nosuid,nodev,size=220m,mode=1777 \
    --log-opt max-size=2m --log-opt max-file=2 \
    --mount "type=bind,src=$ipc,dst=/ipc" "$image" >/dev/null
fi
docker start "$name" >/dev/null
i=0
until [ -S "$ipc/preview.sock" ]; do
  i=$((i + 1))
  [ "$i" -lt 30 ] || exit 1
  sleep 1
done
