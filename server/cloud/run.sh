#!/bin/sh
# Partita Cloud Core keepalive script
# Example crontab entries:
#   * * * * * /opt/partita-cloud/run.sh
#   @reboot   /opt/partita-cloud/run.sh
cd "$(dirname "$0")" || exit 1
NODE_BIN="${PARTITA_NODE_BIN:-$HOME/.local/node/bin/node}"
[ -x "$NODE_BIN" ] || NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "node not found" >> cloud.err
  exit 1
fi
if [ -f cloud.pid ]; then
  pid=$(cat cloud.pid)
  if [ -r "/proc/$pid/cmdline" ] && tr '\0' ' ' < "/proc/$pid/cmdline" | grep -q "cloud-core.mjs"; then
    exit 0
  fi
fi
export PARTITA_DATA_DIR="$(pwd)"
nohup "$NODE_BIN" --max-old-space-size=256 --env-file-if-exists=.env dist/cloud-core.mjs cloud-config.json </dev/null >>cloud.log 2>>cloud.err &
echo $! > cloud.pid
