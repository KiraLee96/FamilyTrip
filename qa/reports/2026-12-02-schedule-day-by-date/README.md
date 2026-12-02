# 安排所属天数按日期计算 · 前后对比取证（2026-12-02，P2 / issue #12）

## 结论

行程详情页「行程」tab 的天数原来按**第几个有安排的日子**编号：行程 12/01 出发，
先加 12/04、再加 12/02 时，两条安排显示「第 1 天 / 第 2 天」，与日期对不上。

修复后按「安排日期 − 行程起始日」计算：12/02 = 第 2 天、12/04 = 第 4 天；
把起始日期改成 11/30 后，同两条安排变成第 3 天 / 第 5 天，归属同步更新。
长图（`TripPosterSheet`）原本就是这个口径，这次抽成同一个纯函数，避免两处漂移。

## 复现与取证

探针：`qa/probes/2026-12-02-schedule-day-by-date.cjs`（puppeteer 请求拦截伪造后端，
不依赖真实服务与生产数据）。同一份假后端、390×844、同一主题，只改前端构建产物。

```bash
# 基线（main @ b62a658）与修复分支各构建一份 H5（API_BASE_URL 指向被拦截的假后端）
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-schedule-day-by-date.cjs /tmp/ftqa/dist-day-before 5317 before 2026-12-01
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-schedule-day-by-date.cjs /tmp/ftqa/dist-day-after  5318 after  2026-12-01
# 起始日期改成 11/30 的第二组
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-schedule-day-by-date.cjs /tmp/ftqa/dist-day-before 5317 before 2026-11-30
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-schedule-day-by-date.cjs /tmp/ftqa/dist-day-after  5318 after  2026-11-30
```

| 场景（乱序添加：先 12/04、后 12/02） | 修复前（HEAD b62a658）                             | 修复后                                           |
| ------------------------------------ | -------------------------------------------------- | ------------------------------------------------ |
| 行程 12/01 出发                      | ![before](before-start-2026-12-01.png) 第1天/第2天 | ![after](after-start-2026-12-01.png) 第2天/第4天 |
| 起始日期改为 11/30                   | ![before](before-start-2026-11-30.png) 第1天/第2天 | ![after](after-start-2026-11-30.png) 第3天/第5天 |

每次截图同时落 `*.json`（当天标题文本 + 页面文本 + 控制台错误），便于无图复核。

## 修复内容

1. `utils/dateRange.ts` 新增 `tripDayNo(date, startDate)`：按日期差算天数，起始日 = 第 1 天；
   日期早于起始日按第 1 天兜底，起始日缺失/非法返回 `null` 由调用方回退。
2. `TripDetailPage` 的每日时间轴改用该函数，并接收行程 `startDate`；起始日期变更后
   同一条安排的天数随 props 更新。
3. `TripPosterSheet` 的长图天数改为复用同一函数（输出口径不变）。

## 验证

- `pnpm run verify`：lint / typecheck / test 全部通过（见 PR）。
- H5 实测：上面的两组前后对比 + 控制台无报错。
- 未验证：**iOS 真机 / 微信小程序端**（本机无微信开发者工具）。本次改动是
  与平台无关的纯日期计算 + 列表标签渲染，真机复测仍需人工。
