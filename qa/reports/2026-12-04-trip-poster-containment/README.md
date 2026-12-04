# 长图弹层 H5 前后对照取证（2026-12-04，P1 反馈 #20）

## 背景

小程序端长图弹层原来用老版 `Taro.createCanvasContext` 画布。老版 canvas 是**原生组件**，
微信明确不允许父级用 `overflow: hidden` 裁剪它，层级也永远最高。所以 #19 加的预览
滚动区只能裁住普通节点：长图继续画到弹层外面，盖住底部「重新生成 / 分享 / 保存」。

修复已经由 #21 合入 `main`：

- `90febd4`：小程序画布改为 `type="2d"` 同层渲染，`SelectorQuery` 取节点，
  `canvasToTempFilePath({ canvas })` 导出；绘制适配器与 H5 共用 `webPainter`，字体栈按端分开；
- `fe5dd67` 追补：小程序端只给 `id`，不再同时给 `canvas-id`。

本报告只补这次最缺的 H5 回归取证。对应 PR 只带 `qa/reports/` 目录，不改
`TripPosterSheet.tsx`（修复代码已以 #21 的形态在 `main` 上）。

## 取证方法

探针复用仓库既有脚本（puppeteer + 请求拦截假后端，不依赖真实服务 / 生产数据）：

```bash
# 基线：main @ 651f949（#21 合入前，构建 /tmp/ftqa/dist-contain-before）
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-trip-poster-scroll.cjs /tmp/ftqa/dist-contain-before 5317 before
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-trip-poster-save.cjs   /tmp/ftqa/dist-contain-before 5319 before

# 修复后：main @ fe5dd67（#21 + 只给 id 追补，构建 /tmp/ftqa/dist-contain-after-main）
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-trip-poster-scroll.cjs /tmp/ftqa/dist-contain-after-main 5318 after
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-trip-poster-save.cjs   /tmp/ftqa/dist-contain-after-main 5320 after
```

同一 390×844 视口、同一份假后端、同一主题、同一 UI 状态。H5 的截图在修复前后
**逐字节相同（sha256 一致）**，说明 #21 的小程序端改动没有让 H5 回归；这些截图
不能代替小程序真机验收。

| 场景                             | 基线 main @ 651f949                                             | 修复后 main @ fe5dd67                                    |
| -------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------- |
| 打开长图弹层（初始位置）         | ![before-top](before-preview-top.png) 预览区可继续下滑          | ![after-top](after-preview-top.png) 与基线一致           |
| 在预览区滚轮向下滚到底           | ![before-scrolled](before-preview-scrolled.png) 整张长图可看到  | ![after-scrolled](after-preview-scrolled.png) 与基线一致 |
| 生成后底部三个操作按钮（同一屏） | ![before-sheet](before-poster-sheet.png) 按钮在弹层内、可见可点 | ![after-sheet](after-poster-sheet.png) 与基线一致        |

探针断言（原始输出见 `before-scroll.json` / `after-scroll.json`、
`before-save.json` / `after-save.json`）：

| 断言                                                           | 基线   | 修复后 |
| -------------------------------------------------------------- | ------ | ------ |
| 滚轮能带动预览（`firstWheel.canvasMoved`，负数=画面向上）      | `-500` | `-500` |
| 滚到底时长图底部可见（`bottomReachable`）                      | true   | true   |
| 长图生成后三个按钮都在视口和弹层内（`inViewport` / `inSheet`） | true   | true   |
| 三个按钮中心 hit-test 命中按钮本身（`hitTest`）                | true   | true   |
| 点「保存」走到下载（`saveTap.downloads`）                      | 1 张   | 1 张   |
| 不支持系统分享时有「保存图片」出口（`shareTap.modal`）         | true   | true   |

## 小程序构建产物静态核对（main @ fe5dd67）

`pnpm --filter @family-trip/client run build:weapp` 通过。构建产物里的关键片段：

```text
apps/client/dist/common.js:
  type:"2d",canvasId:B?void 0:G,id:G
  createSelectorQuery().select("#".concat(G)).fields({node:!0,size:!0},...)
  canvasToTempFilePath({canvas:...,x:0,y:0,width:...,height:...,destWidth:...,destHeight:...})

apps/client/dist/base.wxml:
  <canvas ... type="{{i.p2}}" ... id="{{i.uid||i.sid}}" ...>

createCanvasContext 在 dist 中的引用数：0
```

即：小程序端传入 `type="2d"` 与 `id="trip-poster"`、不再传 `canvas-id`；绘制前用
SelectorQuery 拿节点，导出传 `canvas` 而不是 `canvasId`，老版画布 API 已不再使用。

## 未验证 / 遗留

- **未验证：小程序真机**。本环境没有微信开发者工具与真机，无法渲染 weapp。因此
  「长图被裁在预览区内、上下可滑、底部三个按钮常驻可点」和「分享 / 保存能出图
  （750 逻辑宽）」仍需人工在真机走查；本报告只覆盖 H5 回归与小程序构建产物核对。
- 长图底部画布空白由既有 `estimateHeight` 估算产生，本工单未改动。
