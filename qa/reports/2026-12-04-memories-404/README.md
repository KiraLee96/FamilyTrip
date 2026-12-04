# 年度回忆 404 · 家庭 id 过期自愈 —— 前后对比取证（2026-12-04，P1 / issue #16）

## 结论

「规划」页年度回忆区块的 `GET /api/memories?familyId=...&type=ANNUAL&year=...` 返回 404，
根因不是路由缺失，而是**客户端把「我的第一个家庭」缓存进了模块内存**：家庭在别处被解散后，
这份缓存仍指向已解散的 `familyId`，服务端 `assertFamilyMember` 找不到有效成员关系，
按「资源不存在」回 `4040`。

- 修复前：404 被 `AnnualMemorySection` 当成空数据，显示「2026 年的回忆还没生成」——
  看着像「本年没生成」，点「生成」还会再吃一次同样的 404（假空态）。
- 修复后：4040 时丢掉家庭 id 缓存、重新解析家庭、**重试一次**；成功则照常展示回忆卡。
  重试仍 4040 时就地显示失败原因 + 重试入口，不再伪装成「还没生成」。

> 线上库复核（2026-12-04，只读）：issue 里那个 `familyId` 对应的 `family` 与
> `family_member` 行 `deleted_at = 2026-12-03 11:20`（家庭已解散），账号当前仍在一个
> 有效家庭里 —— 与「缓存过期后可自愈」的判断一致。生产库具体 id 不在本报告重复。

## 复现与取证

探针：`qa/probes/2026-12-04-memories-404.cjs`（puppeteer 请求拦截伪造后端，
不依赖真实服务与生产数据）。同一份假后端、390×844、同一主题，只改前端构建产物。

两个场景（fake 后端用合成 id `100` = 已解散的缓存家庭、`200` = 当前仍有效的家庭）：

- **A. 缓存过期但仍有有效家庭**：首次 `/memories?familyId=100` 回 4040；客户端应刷新家庭后
  用 `familyId=200` 重试成功。
- **B. 重试仍 4040**：`/memories?familyId=200` 也回 4040；应显示错误 + 重试。

```bash
# 基线（main @ b65a0aa，修复的上一提交）与修复版本（main @ 3ef1772）各构建一份 H5
# （API_BASE_URL 指向被拦截的假后端，构建期注入）
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-memories-404.cjs /tmp/ftqa/dist-mem-before 5440 before
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-memories-404.cjs /tmp/ftqa/dist-mem-after  5441 after
```

| 场景                      | 修复前（基线 b65a0aa）                                                               | 修复后（3ef1772）                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| A 缓存过期 → 自动重试成功 | ![before](before-stale-recovered.png) 假空态「2026 年的回忆还没生成」，只有 1 次请求 | ![after](after-stale-recovered.png) 重试后展示「年度回忆 · 2026」快照卡（花销 / 照片） |
| B 重试仍 4040             | ![before](before-persistent-404.png) 仍是假空态                                      | ![after](after-persistent-404.png) 「资源不存在（code 4040）」+ 重试                   |

请求序列（同时落盘在 `before-result.json` / `after-result.json`）：

```text
# 修复前（两种场景相同）
GET /memories?familyId=100&type=ANNUAL&year=2026            # 4040 → 不再重试，显示假空态

# 修复后 A
GET /memories?familyId=100&type=ANNUAL&year=2026            # 4040
GET /families                                               # 丢掉缓存后重新解析
GET /memories?familyId=200&type=ANNUAL&year=2026            # 200 → 再取 /memories/m1
# 修复后 B：重试那次仍 4040 → 错误框 + 重试，最多两次 /memories
```

## 修复内容（commit `3ef1772`，已在 main）

- `apps/client/src/api/http.ts`：新增 `withCurrentFamily()`——4040 时丢弃 familyId 缓存、
  重新解析家庭、重试一次；`createFamily` / `joinFamily` 补 `resetFamilyIdCache()`。
- `apps/client/src/pages/PlanPage.tsx`：年度回忆拉取失败不再伪装成「还没生成」，
  就地显示原因 + 重试。
- `apps/server/src/domains/memory/memory.service.ts`：`assertFamilyMember` 对齐 wish / media / trip
  （`findUnique` 精确匹配 + 代管 `managedBy` 兜底）。
- 测试：`apps/server/test/memory-list.test.ts`（列表/详情/非成员 4040）、
  `apps/client/src/api/__tests__/memories-family-retry.test.ts`（4040 重试 3 例）。

## 验证

- `pnpm run verify`：lint / typecheck / test 全部通过（server 509 例 / client 268 例，见 PR）。
- 非家庭成员访问 `/memories` 仍回 `4040`：`apps/server/test/memory-list.test.ts`。
- H5 实测：上面两组前后对比，假后端与截图逐项落盘。
- 未验证：**微信小程序真机**（本机无微信开发者工具，需重新构建产物后人工走一遍）。
  本报告是 H5 行为取证，不能替代真机证据；线上服务端发布状态也不在本报告范围。
