# 行程长图预览滑动 · 前后对比取证（2026-12-04，P2 反馈 #18）

## 结论

反馈「生成的长图无法上下滑动查看，超出屏幕的部分看不到」对应两处代码问题：

1. **预览区根本不能滚**：`TripPosterSheet` 的画布容器 `overflow: hidden`，弹层本身也
   `overflow: hidden`；长图比可视区高时，超出的部分被直接裁掉，滚轮/手指都带不动内容。
2. **错误状态只有一行字，没有就近的重试入口**：生成失败时提示在画布上方，重试按钮在
   弹层最底部，长图很高时用户看到错误却找不到下一步。

另外顺带修掉一个会让长图**少画一截**的时序问题：画布高度按初始值 1200 绘制、数据到位后的
真实高度（本用例 2654 逻辑像素）还没同步就开画时，长图底部会被截掉。现在高度同步前不画，
画布尺寸与导出尺寸始终用数据算出的一致。

## 复现与取证

探针：`qa/probes/2026-12-04-trip-poster-scroll.cjs`
（puppeteer 请求拦截伪造后端，不依赖真实服务与生产数据；4 天 × 5 条安排拼出一张约 2654 逻辑像素高的长图，
远高于弹层可视区）。

```bash
# 基线（本工单分支改动前）与修复后各构建一份 H5（API_BASE_URL 指向被拦截的假后端 5399）
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-trip-poster-scroll.cjs /tmp/ftqa/dist-scroll-before 5317 before
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-trip-poster-scroll.cjs /tmp/ftqa/dist-scroll-after  5318 after
```

| 场景（390×844、同一份假后端、同一主题） | 修复前                                                                             | 修复后                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 打开长图弹层（初始位置）                | ![before-top](before-preview-top.png) 长图只露到 Day 3 中段，Day 4 看不到          | ![after-top](after-preview-top.png) 预览区自成滚动容器，可继续往下滑                        |
| 在预览区用滚轮向下滚到底                | ![before-scrolled](before-preview-scrolled.png) 画布纹丝不动，与上图**逐字节相同** | ![after-scrolled](after-preview-scrolled.png) 滚到底后 Day 3 尾部、Day 4 与底部落款全部可见 |
| 生成失败                                | ![before-error](before-error.png) 只有一行错误文字，重试要到底部找「重新生成」     | ![after-error](after-error.png) 错误提示下方直接给「重新生成」按钮                          |

探针断言（原始输出见 `before.json` / `after.json`，人工核对口径一致）：

| 断言                                                          | 修复前                                                | 修复后 |
| ------------------------------------------------------------- | ----------------------------------------------------- | ------ |
| 首次自动生成就是完整长图（`firstRenderComplete`）             | true（本机未触发截断时序）                            | true   |
| 滚轮能带动预览（`firstWheel.canvasMoved`，负数=画面向上移动） | `0`                                                   | `-500` |
| 滚到底时预览区 `scrollTop`                                    | `0`（`scrollHeight 964 > clientHeight 544` 却滚不动） | `554`  |
| 长图底部进入可视区（`bottomReachable`）                       | `false`                                               | `true` |
| 生成失败时不滚动也能看到重试入口（`retryInErrorBox`）         | `false`（只有底部「重新生成」）                       | `true` |
| 点重试后重新生成成功（`retrySucceeded`）                      | `true`                                                | `true` |

修复前初始可见比例 `0.566`（只能看到 56.6% 的长图）；修复后预览区初始可见 `0.434`，
但可以滚动到 `bottomVisible: true`，即整张长图都能看到。

## 修复内容

- `apps/client/src/components/TripPosterSheet.tsx`
  - 弹层中间内容（说明、封面标题、画布、生成状态）放进 `ScrollView scrollY`；标题栏与
    底部「重新生成 / 分享 / 保存」固定，长图再长也能滑到底；
  - 生成失败提示移到滚动区之外，并新增「重新生成」按钮，错误状态不用再滚到底部找入口；
  - 画布高度改为从行程数据统一计算（`neededHeight`），高度同步到画布前不自动开画，
    避免按初始 1200 高度绘制导致长图底部被截断。
- `apps/client/src/styles/theme.css`
  - 新增 `.poster-sheet__body`（`flex:1; min-height:0; max-height:62vh`）作为预览滚动区；
  - `.poster-err` 改成横向布局并新增 `.poster-err__retry` 重试按钮样式。

## 未验证 / 遗留

- **未验证：小程序真机**。本环境没有微信开发者工具与真机：`scroll-view` 内原生 canvas
  在真机上的滚动与截图（`canvasToTempFilePath`）需要人工走查；H5 已按上表实测。
- 长图本身高度由 `estimateHeight` 估算，底部会留一段画布空白（既有行为，本工单未改动）；
  不影响滚动查看完整行程内容。
