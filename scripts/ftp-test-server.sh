#!/usr/bin/env bash
# Starts (or stops) a throwaway pure-ftpd server with TLS for the integration tests.
#   scripts/ftp-test-server.sh start   -> listens on 127.0.0.1:2121, user "deploy" / "deploy-password"
#   scripts/ftp-test-server.sh stop
# The self-signed certificate (CN and SAN "localhost") is written to .tmp/ftp-server/cert.pem.
set -euo pipefail

NAME="ftp-deploy-test-server"
IMAGE="ftp-deploy-test-server"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/.tmp/ftp-server"

stop() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
}

start() {
  stop
  mkdir -p "$DIR"
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 \
    -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost" \
    -keyout "$DIR/key.pem" -out "$DIR/cert.pem" >/dev/null 2>&1
  cat "$DIR/key.pem" "$DIR/cert.pem" > "$DIR/pure-ftpd.pem"

  docker build -q -t "$IMAGE" "$ROOT/tests/ftp-server" >/dev/null
  docker run -d --name "$NAME" \
    -p 127.0.0.1:2121:21 -p 127.0.0.1:46100-46109:46100-46109 \
    -v "$DIR/pure-ftpd.pem:/etc/ssl/private/pure-ftpd.pem:ro" \
    "$IMAGE" >/dev/null

  for _ in $(seq 1 30); do
    if (exec 3<>/dev/tcp/127.0.0.1/2121) 2>/dev/null; then
      echo "FTP test server ready on 127.0.0.1:2121"
      return 0
    fi
    sleep 1
  done
  echo "FTP test server did not start" >&2
  docker logs "$NAME" >&2 || true
  return 1
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  *) echo "usage: $0 start|stop" >&2; exit 2 ;;
esac
