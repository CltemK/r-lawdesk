#!/bin/sh
# 律所工作台一键安装（macOS / Linux）：注册本地插件市场并安装插件 + 生成启动脚本 ~/.local/bin/zcode-lawdesk。
# 注意：内置插件清单编译在 zcode.cjs / app.asar 里，seed 进 resources/glm/packages 不会被加载（2026-11-07 真机证实），
# 本地市场（directory 源）才是第三方插件的正确装法。
# 用法：./install.sh [ZCode.app 路径或安装目录]    卸载：./install.sh --uninstall [同上]
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
APP="${1:-}"
if [ "$APP" = "--uninstall" ]; then UNINSTALL=1; APP="${2:-}"; fi
CLI=""
for c in "$APP" /Applications/ZCode.app "$HOME/Applications/ZCode.app" /opt/ZCode /usr/lib/zcode /usr/share/zcode; do
  [ -n "$c" ] || continue
  if [ -f "$c/Contents/Resources/glm/zcode.cjs" ]; then CLI="$c/Contents/Resources/glm/zcode.cjs"; break; fi
  if [ -f "$c/resources/glm/zcode.cjs" ]; then CLI="$c/resources/glm/zcode.cjs"; break; fi
done
[ -n "$CLI" ] || { echo "找不到 ZCode 安装（传入 ZCode.app 或安装目录）"; exit 1; }
# Node.js 检查：插件的 MCP 服务由 ZCode 以 `node mcp/server.mjs` 启动（.mcp.json），没有 node 面板就读不到任何数据；
# 本脚本调用 ZCode CLI 也要用它。
NODE=$(command -v node || true)
if [ -z "$NODE" ]; then
  echo "未找到 Node.js（PATH 上没有 node）。律所工作台的核心功能（看板、建项目、归集、期限）依赖它。"
  echo "请到 https://nodejs.org 安装 LTS 版（v18 及以上，建议 v22+）后重跑本脚本。"
  exit 1
fi
NODE_VER=$("$NODE" -v 2>/dev/null || true)
NODE_MAJOR=$(printf '%s' "$NODE_VER" | sed -n 's/^v\{0,1\}\([0-9][0-9]*\)\..*/\1/p')
if [ -z "$NODE_MAJOR" ] || [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node.js 版本过低或无法运行（检测到：${NODE_VER:-无输出}，需要 v18 及以上，建议 v22+）。请升级后重跑本脚本。"
  exit 1
fi
echo "Node.js：$NODE_VER（$NODE）"
[ "$NODE_MAJOR" -lt 22 ] && echo "  提示：建议 Node.js 22 LTS 及以上——低版本读不到 ZCode 的会话索引，「正在处理」等会话信息会缺失。"
case "$NODE" in
  "$HOME"/.nvm/*|"$HOME"/.volta/*|"$HOME"/.fnm/*|"$HOME"/.asdf/*)
    echo "  注意：node 装在 $NODE（版本管理器目录）。从程序坞/启动台打开的 ZCode 不读 shell 配置，可能找不到它；"
    echo "        面板没数据时，在终端里运行 ~/.local/bin/zcode-lawdesk 打开，或另装一份系统级 Node（nodejs.org 安装包 / Homebrew）。" ;;
esac
if [ -n "$UNINSTALL" ]; then
  "$NODE" "$CLI" plugins uninstall r-lawdesk@r-lawdesk-market || true
  "$NODE" "$CLI" plugins marketplace remove r-lawdesk-market || true
  rm -rf "$HOME/.local/bin/zcode-lawdesk"; echo "已卸载"; exit 0
fi
"$NODE" "$CLI" plugins marketplace add "$HERE" 2>/dev/null || "$NODE" "$CLI" plugins marketplace update r-lawdesk-market
echo "已注册本地市场：r-lawdesk-market -> $HERE"
"$NODE" "$CLI" plugins install r-lawdesk@r-lawdesk-market
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\nexec "%s/lawdesk-pro/start.sh" "$@"\n' "$HERE" > "$HOME/.local/bin/zcode-lawdesk"
chmod +x "$HOME/.local/bin/zcode-lawdesk"
echo "已生成启动命令：~/.local/bin/zcode-lawdesk（完全退出 ZCode 后用它打开）"
