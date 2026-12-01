#!/bin/sh
# Railway runs this hook on boot and wake. The Docker socket may still be starting.
(
  attempt=0
  while [ "$attempt" -lt 20 ]; do
    if /usr/local/bin/docker start atoms-studio-web >/dev/null 2>&1; then
      printf '%s Atoms Studio container running\n' "$(date -u '+%FT%TZ')"
      exit 0
    fi
    attempt=$((attempt + 1))
    sleep 1
  done
  printf '%s Unable to start Atoms Studio container\n' "$(date -u '+%FT%TZ')"
) </dev/null >>/var/log/atoms-studio-startup.log 2>&1 &
