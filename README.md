# FamilyTrip

家庭出行计划（微信小程序首发，H5 预留）：`apps/client`（Taro 4 + React 18）与 `apps/server`（NestJS 10 + Prisma + MySQL）。

## 常用命令

```bash
pnpm install
pnpm run verify          # lint + typecheck + test（含安全与架构不变量守卫）
pnpm dev:server          # 本地后端 (:3000)
pnpm dev:client          # 客户端 H5（本地联调需显式设置 API_BASE_URL=http://127.0.0.1:3000/api）
```
