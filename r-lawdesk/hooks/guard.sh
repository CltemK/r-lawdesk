#!/bin/sh
# 首轮初稿护栏启动器：只有带 LAWDESK_DRAFT 的会话（工作台起的无头初稿）才起 node 判定，普通会话直接放行（不拖慢每次工具调用）。
[ -n "$LAWDESK_DRAFT" ] || exit 0
exec /bin/sh "$(dirname "$0")/runtime.sh" "$@"
