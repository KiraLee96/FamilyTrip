# 行程手账「即将出行」空数据 · 前后对比取证（2026-12-05，P2 反馈 #25）

## 结论

反馈「已有行程但即将出行无数据」的根因在客户端筛选口径，不在服务端数据：

- `POST /trips` 创建行程时状态**恒为 `DRAFT`**（`trip.service.ts` 的 `create`），且服务端没有「草稿转已计划」的入口；
- 行程手账却只把 `PLANNED / ONGOING` 算作「即将出行」；
- 于是带未来日期的正常行程被沉到「更早的行程」，上方「即将出行」只剩空状态。

修复：把「未结束且最后一天不早于今天」的行程都算即将出行（`tripIsUpcoming`），
仅排除 `FINISHED / CANCELLED`。无日期时保持原口径：`PLANNED / ONGOING` 仍进即将出行，
`DRAFT` 留在下方。

## 复现与取证

同一份真实内存后端（`apps/server`，无 `DATABASE_URL`），同一个账号、同一趟行程：

- 行程：`元旦 · 去杭州`，`2027-01-01 ~ 2027-01-03`，`status=DRAFT`（接口原样返回，未手动改状态）
- 视口：390×844（2x），同一主题、同一 H5 路由 `/#/pages/TripsPage`
- 基线：`main` @ `5804d17`（本工单改动前）；修复后：本工单分支 commit

| 场景（同一账号 / 同一行程） | Before（5804d17）                                                 | After（本工单）                                                            |
| --------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 行程手账首屏                | ![before](before-trips-upcoming.png) 「即将出行」空，行程沉在下方 | ![after](after-trips-upcoming.png) 「即将出行」显示 `元旦 · 去杭州`        |
| 没有任何未来行程            | —（基线同样显示空状态文案）                                       | ![after-empty](after-trips-empty.png) 显示「没有即将到来的行程」而不是空白 |

H5 抓取时的页面文本（脚本输出）：

```text
[before] 即将出行 ✨ 没有即将到来的行程 更早的行程 元旦 · 去杭州 ... 草稿
[after]  即将出行 元旦 · 去杭州 📍 杭州 📅 2027/01/01 - 01/03 · 3 天 ... 草稿
[after-empty] 即将出行 ✨ 没有即将到来的行程 更早的行程 去年 · 回老家 ... 已完成
```

## 修复内容

- `apps/client/src/utils/constants.ts`：新增 `tripIsUpcoming`，按「未结束 + 最后一天不早于今天」判定；
- `apps/client/src/pages/TripsPage.tsx`：改用 `tripIsUpcoming` 分组，排序取 `startDate ?? endDate`（只填结束日的行程也有稳定顺序）；
- `apps/client/src/utils/__tests__/tripUpcoming.test.ts`：覆盖 DRAFT 未来/过期/单日/无日期、PLANNED/ONGOING、FINISHED/CANCELLED。

## 未验证 / 遗留

- **未验证：小程序真机**。本环境没有微信开发者工具与真机，H5 已按上表实测；
  小程序端走同一份 `TripsPage` 逻辑，仍需发版前真机走查。
- 无服务端改动，不涉及数据库迁移、依赖、`deploy/` 与 `cloudfunctions/`。
