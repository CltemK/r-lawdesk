#!/bin/sh
# 律所工作台 Pro 启动器（macOS / Linux）：优先 ZCode 自带运行时，其次 node（≥ 22）。
HERE=$(cd "$(dirname "$0")" && pwd)
for z in "$LAWDESK_ZCODE_PATH" "/Applications/ZCode.app/Contents/MacOS/ZCode" "$HOME/Applications/ZCode.app/Contents/MacOS/ZCode" /opt/ZCode/zcode /usr/lib/zcode/zcode; do
  if [ -n "$z" ] && [ -x "$z" ]; then ELECTRON_RUN_AS_NODE=1 exec "$z" "$HERE/cli.mjs" --zcode-path "$z" "$@"; fi
done
exec node "$HERE/cli.mjs" "$@"
