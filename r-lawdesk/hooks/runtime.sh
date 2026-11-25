#!/bin/sh
# POSIX 启动器：用法 runtime.sh <脚本> [参数…]。找 node（PATH → 常见位置 → ZCode 自带运行时）。
# 找不到时退出 0（钩子静默放行，不打扰对话）。
TARGET="$1"; [ -n "$TARGET" ] || exit 0; shift
if command -v node >/dev/null 2>&1; then exec node "$TARGET" "$@"; fi
for c in /usr/local/bin/node /opt/homebrew/bin/node /usr/bin/node "$HOME/.volta/bin/node"; do
  [ -x "$c" ] && exec "$c" "$TARGET" "$@"
done
for z in "/Applications/ZCode.app/Contents/MacOS/ZCode" /opt/ZCode/zcode /usr/lib/zcode/zcode "$HOME/.local/share/ZCode/zcode"; do
  if [ -x "$z" ]; then ELECTRON_RUN_AS_NODE=1 exec "$z" "$TARGET" "$@"; fi
done
exit 0
