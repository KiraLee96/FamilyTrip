# 行程详情页白屏 · 前后对比取证（2026-11-30，P0）

## 结论

白屏不是「请求失败」——`useAsync` 早就把请求失败渲染成 `ErrorBox`。真正会白屏的是
**数据拿到了、渲染时抛错**：React 会卸载整棵页面树，用户只能看到底色。

本次复现到的一条真实路径：

1. 从「回忆墙 → 回忆档案卡」进入行程详情，落点是 `?tab=memory&readonly=1`
   （见 `apps/client/src/pages/MemoryPage.tsx` 的 `MemoryArchiveCard`）；
2. `memory_archive.snapshot_json` 是**不可变 JSON**，历史快照可能缺后来新增的字段
   （如 `memberNames` / `expenseSummary.byCategory`）；
3. `components/MemoryCard.tsx` 直接 `snapshot.trip.memberNames.length` →
   `TypeError` → 整页白屏。退出重进若走默认「行程」tab，就绕开了这段渲染 ——
   与反馈「退出重进才恢复」一致。

## 复现与取证

探针：`qa/probes/2026-11-30-trip-detail-white-screen.cjs`（puppeteer 请求拦截伪造
后端，不依赖真实服务与生产数据；快照故意缺 `memberNames`）。

```bash
# 基线（main @ b85987b）与修复分支各构建一份 H5（API_BASE_URL 指向被拦截的假后端）
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-11-30-trip-detail-white-screen.cjs /tmp/ftqa/dist-before 5317 before
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-11-30-trip-detail-white-screen.cjs /tmp/ftqa/dist-after  5318 after
```

| 场景（390×844、同一份假后端、同一主题） | 修复前（HEAD b85987b）                  | 修复后                                              |
| --------------------------------------- | --------------------------------------- | --------------------------------------------------- |
| 默认「行程」tab：时间轴 + 每日安排      | ![before](before-itinerary.png)         | ![after](after-itinerary.png)                       |
| 「回忆」tab：旧快照（缺 memberNames）   | ![before](before-memory-blank.png) 白屏 | ![after](after-memory-recovered.png) 回忆卡正常渲染 |

修复前 `document.body.innerText.length = 0`；修复后为 271，回忆卡正常显示。
默认「行程」tab 修复前后内容一致（447 字符），时间轴与每日安排未受影响。

## 修复内容

1. `MemoryCard` 对旧快照字段做缺省兜底（`memberNames ?? []`、`byCategory ?? {}`）；
2. `TripDetailPage` 增加页面级错误边界 + tab 级错误边界：任何未预期的渲染异常都
   变成「错误提示 + 重试」，不再白屏；重试会重新挂载子树并重新取数；
3. 行程数据缺失时给错误态 + 重试，不再 `trip.data!` 解引用；`members` 缺省为 `[]`；
4. 照片 tab 的 `createdAt`、回忆 tab 的单篇快照请求失败也一并兜住。

## 验证

- `pnpm run verify`：lint / typecheck / test 全部通过（见 PR）。
- H5 实测：上面的前后对比 + 五个 tab 均可正常渲染（探针取证）。
- 未验证：**iOS 真机 / 微信小程序端**（本机无微信开发者工具与 iOS 设备）。
  本次修复覆盖的是与平台无关的渲染期崩溃路径，并加了页面级兜底；真机复测仍需人工。
