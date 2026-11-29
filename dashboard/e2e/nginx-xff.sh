#!/bin/sh
# E11.10: the image's nginx writes the client address from the connection and never passes on a header the client sent.
# Needs Docker and the dashboard image (make image). No compose stack. Prints OK or FAIL and exits 1 on FAIL.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
image=${DASHBOARD_IMAGE:-pp/dashboard:dev}
net=pp-e2e-xff-$$
cleanup() { docker rm -f "$net-echo" "$net-dash" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create "$net" >/dev/null
docker run -d --name "$net-echo" --network "$net" --security-opt label=disable -v "$here/echo.conf:/etc/nginx/conf.d/default.conf:ro" nginxinc/nginx-unprivileged:1.28-alpine >/dev/null
docker run -d --name "$net-dash" --network "$net" -e GATEWAY_UPSTREAM="http://$net-echo:8080" "$image" >/dev/null
end=$(( $(date +%s) + 30 ))
until docker exec "$net-dash" wget -q -O /dev/null http://127.0.0.1:8080/healthz 2>/dev/null; do
  [ "$(date +%s)" -lt "$end" ] || { echo "FAIL the dashboard container did not start"; exit 1; }
  sleep 1
done
# the stand-in may start a moment after the dashboard: try a few times
got=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  got=$(docker exec "$net-dash" wget -q -O - --header 'X-Forwarded-For: 203.0.113.99' http://127.0.0.1:8080/api/market/instruments 2>/dev/null || true)
  [ -n "$got" ] && break
  sleep 1
done
case "$got" in
  *203.0.113.99*) echo "FAIL nginx passed the client's own X-Forwarded-For on: $got"; exit 1 ;;
  'xff=[127.0.0.1]') echo "OK   nginx sent X-Forwarded-For from the connection (127.0.0.1 here), not the client's header: $got" ;;
  *) echo "FAIL unexpected answer: $got"; exit 1 ;;
esac
