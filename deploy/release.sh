#!/usr/bin/env bash
# ============================================================================
# FamilyTrip 后端发布构建脚本（Ubuntu / 腾讯云轻量服务器）
# ============================================================================
# 严格遵循「先数据库迁移 → 再生成 Prisma Client → 再构建 → 最后重启进程」顺序：
#   · 2026-11-19 新增 wish_trip 多对多关联表及回填迁移（20261119000000_wish_trip_m2n），
#     必须先执行 `prisma migrate deploy` 再启动新代码，否则读写 wish_trip 会报 1146。
#   · 本脚本默认只做只读检查与本地构建；传入 `--apply` 才会执行数据库迁移与 pm2 重启。
#   · 绝不触碰共机的 XLFamily / food-api 进程。
# ============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_DIR="${ROOT_DIR}/apps/server"
APPLY=false

if [[ "${1:-}" == "--apply" ]]; then
  APPLY=true
fi

echo "==> [1/5] 安装依赖（frozen-lockfile）"
cd "${ROOT_DIR}"
pnpm install --frozen-lockfile

echo "==> [2/5] 校验 Prisma Schema 并生成客户端"
cd "${SERVER_DIR}"
pnpm exec prisma validate
pnpm exec prisma generate

echo "==> [3/5] 检查待执行数据库迁移状态"
if [[ "${APPLY}" == "true" ]]; then
  echo "    已开启 --apply：执行 prisma migrate deploy（先迁移后发版）..."
  pnpm exec prisma migrate deploy
else
  echo "    干跑模式（未传 --apply）：跳过 prisma migrate deploy，仅检查迁移状态"
  pnpm exec prisma migrate status || true
fi

echo "==> [4/5] 类型检查与构建后端产物"
pnpm run typecheck
pnpm run build

echo "==> [5/5] 重启 pm2 服务"
if [[ "${APPLY}" == "true" ]]; then
  pm2 reload family-trip-api --update-env || pm2 start "${ROOT_DIR}/deploy/ecosystem.config.js"
  pm2 save
  echo "==> 发布完成！请执行健康检查：curl -fsS http://127.0.0.1:3010/api/health"
else
  echo "    干跑模式完成。确认无误后请执行：bash deploy/release.sh --apply"
fi
