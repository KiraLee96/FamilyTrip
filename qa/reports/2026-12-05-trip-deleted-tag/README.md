# 行程删除后主页仍显示该行程 —— 前后对照取证

对应 issue #24（feedback-cluster: `trip-deleted-tag-still-shown`）。

## 现象与根因

复现：总览页（tab「总览」）已加载行程「青岛看海」→ 点「下一站」卡进入详情 →
「删除行程」并确认 → 应用跳到「行程」tab → 点底部「总览」切回。

基线（`main` @ `5804d17`）：总览是 tab 页，第一次挂载后由 Taro keep-alive 保活；
它只在挂载时 `GET /trips` 一次，没有像行程 / 规划 / 心愿池那样在 `useDidShow`
里重拉。于是删除后切回的总览仍是旧列表：下一站卡、月份时间轴圆点、预算卡
都还挂着已删除的行程。

修复：`apps/client/src/pages/HomePage.tsx` 增加 `useDidShow` 刷新（首挂载跳过，
与既有 tab 页同口径），并让整页 `Loading` 只出现在**首次取数**时——静默刷新期间
继续渲染旧内容，避免每次切回总览都闪 Loading、把心愿便签 / 最近回忆一起卸载重拉。
刷新失败时 `useAsync` 置 error，页面落到 `ErrorBox + 重试`，不把过期列表留在屏幕上。

## 取证环境

- 同一 390×844、deviceScaleFactor=2、zh-CN、同一假后端（拦截 `/api/**`，不连线上）。
- 同一份 `apps/client` H5 产物，构建方式：
  `API_BASE_URL=http://127.0.0.1:5399/api pnpm --filter @family-trip/client run build:h5`
- 基线：`main` @ `5804d17`（未改代码的 H5 产物）
- 修复后：本分支（改动见 `apps/client/src/pages/HomePage.tsx`）
- 脚本：`qa/probes/2026-12-05-trip-deleted-tag.cjs`

## 结果

| 断言                                     | 基线                                                          | 修复后                                                   |
| ---------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------- |
| 删除后切回总览，页面文本仍含「青岛看海」 | **是**（`deletedTripStillShown: true`）                       | 否（`false`）                                            |
| 月份时间轴「有行程」圆点数（删除前后）   | 1 → **1**                                                     | 1 → **0**                                                |
| 删除后主页刷新失败：显示错误 + 重试      | 否（没有刷新，继续显示已删行程，`staleTripStillShown: true`） | **是**（`服务开小差了，请稍后再试（code 5000）` + 重试） |
| 点重试（后端恢复）后列表                 | —（无重试入口）                                               | 空列表「还没有安排」                                     |

原始 JSON：`before.json` / `after.json`（脚本每次运行的完整断言与请求序列）。

## 截图

| 场景                          | Before（`5804d17`）                                  | After（本分支）                                |
| ----------------------------- | ---------------------------------------------------- | ---------------------------------------------- |
| 删除前：总览有「青岛看海」    | `before-home-with-trip.png`                          | `after-home-with-trip.png`                     |
| 删除行程后切回总览（主场景）  | `before-home-after-delete.png`（仍是青岛）           | `after-home-after-delete.png`（还没有安排）    |
| 删除后刷新失败（验收第 2 条） | `before-home-refresh-failed.png`（无错误，仍是青岛） | `after-home-refresh-failed.png`（错误 + 重试） |
| 点重试后                      | `before-home-retry-ok.png`（无重试入口，仍是青岛）   | `after-home-retry-ok.png`（还没有安排）        |

说明：截图里的小方框是 headless Chromium 缺 Taro 图标字体导致的占位，
与本次改动无关，前后一致。

## 复跑

```bash
# 基线产物 / 修复后产物分别放两个目录，各起一个静态服务（脚本内置，端口见 BASE_URL）
MODE=before BASE_URL=http://127.0.0.1:5317 DIST=<基线 dist-h5> \
  OUT_DIR=qa/reports/2026-12-05-trip-deleted-tag \
  NODE_PATH=<装了 playwright 的 node_modules> \
  node qa/probes/2026-12-05-trip-deleted-tag.cjs

MODE=after BASE_URL=http://127.0.0.1:5318 DIST=<修复后 dist-h5> ...（同上）
```
