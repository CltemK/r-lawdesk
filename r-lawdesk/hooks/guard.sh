#!/bin/sh
# 无人值守初稿与交叉复核护栏启动器：只有带 LAWDESK_DRAFT 或 LAWDESK_CROSS_REVIEW 的会话才起 node 判定，普通会话直接放行。
if [ -z "$LAWDESK_DRAFT" ] && [ -z "$LAWDESK_CROSS_REVIEW" ]; then
  exit 0
fi
exec /bin/sh "$(dirname "$0")/runtime.sh" "$@"
