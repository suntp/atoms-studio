#!/bin/sh
# Railway runs this hook on boot and wake. The Docker socket may still be starting.
(
  attempt=0
  while [ "$attempt" -lt 20 ]; do
    browser=$(/usr/local/bin/docker inspect --format '{{ index .Config.Labels "dev.atoms.verifier" }}' atoms-studio-web 2>/dev/null || true)
    case "$browser" in atoms-preview-*) /usr/local/bin/docker start "$browser" >/dev/null 2>&1 || true ;; esac
    if /usr/local/bin/docker start atoms-studio-web >/dev/null 2>&1; then
      printf '%s Atoms Studio container running\n' "$(date -u '+%FT%TZ')"
      exit 0
    fi
    attempt=$((attempt + 1))
    sleep 1
  done
  printf '%s Unable to start Atoms Studio container\n' "$(date -u '+%FT%TZ')"
) </dev/null >>/var/log/atoms-studio-startup.log 2>&1 &
