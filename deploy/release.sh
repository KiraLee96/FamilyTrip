#!/usr/bin/env bash
# ============================================================================
# 兼容旧入口：真正的发布逻辑在 agent-deploy.sh
# ============================================================================
# 旧实现有三个会直接出事的问题，已废弃（保留这个壳只为不打断肌肉记忆）：
#   · pm2 进程名写成 family-trip-api，实际叫 family-trip → reload 找不到，走 fallback
#   · fallback 用 deploy/ecosystem.config.js，实际是 apps/server/ecosystem.config.cjs
#     → 会起第二个进程抢 3010
#   · 健康检查写 /api/health，实际端点只有 /health → 永远判不出成败
#
# 用法：
#   deploy/release.sh               # 等价于 agent-deploy.sh check（只读）
#   deploy/release.sh --apply       # 等价于 agent-deploy.sh deploy
#   其余参数原样透传（--allow-migration / --force / rollback ...）
# ============================================================================

set -Eeuo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
args=()
for a in "$@"; do
  case "${a}" in
    --apply) args+=(deploy) ;;   # 旧语义：真正执行；新脚本默认是只读 check
    *) args+=("${a}") ;;
  esac
done

if [[ ${#args[@]} -eq 0 ]]; then
  args=(check)
fi

exec "${HERE}/agent-deploy.sh" "${args[@]}"
