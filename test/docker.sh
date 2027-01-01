#!/usr/bin/env bash
# The image as somebody who installs it gets it: built, started on a read-only root file system,
# set up, stopped while pages are connected, started again.
#   bash test/docker.sh
# It needs Docker and curl. It removes the container, the volume and the images that it made.
set -euo pipefail
cd "$(dirname "$0")/.."

name="watchbill-test-$$-$RANDOM"
work="$(mktemp -d)"
password='a long passphrase'
streams=()
images=()
volume=
container=

# Each flag is set before the command that makes the thing, so that one that fails half way is removed
# too. No removal stops the others. "${a[@]+...}": bash 3.2 takes an empty array for an unset one.
cleanup() {
  status=$?
  set +e
  for pid in ${streams[@]+"${streams[@]}"}; do kill "$pid" 2>/dev/null; done
  if [ "$status" != 0 ] && [ -n "$container" ]; then
    echo '--- log of the server' >&2
    docker logs "$name" >&2
  fi
  if [ -n "$container" ] && docker container inspect "$name" >/dev/null 2>&1; then docker rm -f "$name" >/dev/null; fi
  if [ -n "$volume" ] && docker volume inspect "$name" >/dev/null 2>&1; then docker volume rm "$name" >/dev/null; fi
  for image in ${images[@]+"${images[@]}"}; do
    if docker image inspect "$image" >/dev/null 2>&1; then docker image rm "$image" >/dev/null; fi
  done
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

fail() { echo "FAILED: $*" >&2; exit 1; }

wait_healthy() {
  for _ in $(seq 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$name")" = healthy ] && break
    [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || fail 'the server ended'
    sleep 1
  done
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$name")" = healthy ] || fail 'not healthy after 60 s'
  url="http://$(docker port "$name" 8080/tcp | head -n 1)" # a new port after each start
}

# The status of a call. $1: the path. Further arguments go to curl.
status() {
  local path=$1
  shift
  curl -sS -o "$work/answer" -w '%{http_code}' -b "$work/cookies" -c "$work/cookies" "$@" "$url$path"
}
json() { status "$1" -H 'content-type: application/json' -d "$2"; }

echo '--- build'
images+=("$name")
docker build -t "$name" .

echo '--- what the image holds'
docker run --rm --network none "$name" sh -c '
  test "$(id -un)" = node || { echo "runs as $(id -un)"; exit 1; }
  for path in test tools web e2e docs node_modules/react node_modules/react-dom node_modules/vite node_modules/vitest node_modules/typescript; do
    test ! -e "/app/$path" || { echo "holds $path"; exit 1; }
  done
  for path in server/main.ts contract/report.ts dist/index.html package.json node_modules/fastify; do
    test -e "/app/$path" || { echo "lacks $path"; exit 1; }
  done' || fail 'the image does not hold what it has to'

echo '--- start'
volume=yes
docker volume create "$name" >/dev/null
container=yes
docker run -d --name "$name" --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  -v "$name:/data" -e PUBLIC_URL=http://localhost:8080 -p 127.0.0.1::8080 "$name" >/dev/null
wait_healthy

[ "$(status /)" = 200 ] && grep -q '<div id="root">' "$work/answer" || fail 'no pages'

echo '--- set up'
code="$(docker logs "$name" 2>&1 | sed -n 's/^Setup code: //p')"
[ -n "$code" ] || fail 'no setup code in the log'
[ "$(json /api/v1/setup "{\"code\":\"$code\",\"name\":\"Ana\",\"email\":\"ana@example.com\",\"password\":\"$password\",\"team\":false}")" = 200 ] \
  || fail "setup: $(cat "$work/answer")"
docker exec "$name" node server/cli.ts reset-admin-password | grep -q 'http://localhost:8080/invitation/' \
  || fail 'no link to reset the password'

echo '--- stop while three pages are connected'
for i in 1 2 3; do
  curl -sS -N --max-time 60 -b "$work/cookies" -o "$work/events$i" "$url/api/v1/events" 2>/dev/null &
  streams+=($!)
done
for i in 1 2 3; do
  for _ in $(seq 20); do [ -s "$work/events$i" ] && break; sleep 0.2; done
  [ -s "$work/events$i" ] || fail 'a page did not get connected'
done
before=$(date +%s%N)
docker stop -t 30 "$name" >/dev/null
took=$(( ($(date +%s%N) - before) / 1000000 ))
echo "stopped in $took ms"
[ "$took" -lt 10000 ] || fail 'the stop took 10 s or more'
[ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 0 ] || fail 'the server did not end by itself'

echo '--- start again'
docker start "$name" >/dev/null
wait_healthy
rm "$work/cookies"
[ "$(json /api/v1/signin "{\"email\":\"ana@example.com\",\"password\":\"$password\"}")" = 200 ] \
  || fail "signing in again: $(cat "$work/answer")"
[ "$(status /api/v1/me)" = 200 ] || fail 'not signed in'
[ "$(json /api/v1/setup '{"code":"AAAA-AAAA","name":"Marko","email":"marko@example.com","password":"a long passphrase","team":false}')" = 409 ] \
  || fail 'the server can be set up again'

echo '--- compose files'
docker compose -f compose.yaml config -q
DOMAIN=watch.example.com docker compose -f compose.https.yaml config -q

echo '--- arm64'
if [ -e /proc/sys/fs/binfmt_misc/qemu-aarch64 ]; then
  images+=("$name-arm64")
  docker build --platform linux/arm64 -t "$name-arm64" .
  docker run --rm --platform linux/arm64 --network none "$name-arm64" node -e \
    'import("./server/db.ts").then(m => m.openDb(":memory:").close())'
else
  echo 'arm64: not tried, since no emulator for it is present'
fi

echo "size of the image: $(( $(docker image inspect -f '{{.Size}}' "$name") / 1000000 )) MB as Docker counts it"
echo 'OK'
