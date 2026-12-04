# 长图盖住弹层底部按钮 · 同层 2d 画布修复（2026-12-04，P1 反馈 #20）

## 结论

小程序端长图弹层用的是老版 `Taro.createCanvasContext` 画布。老版 canvas 是**原生组件**，
微信明确不允许父级用 `overflow: hidden` 裁剪它，层级也永远最高。所以 #19 加的预览
滚动区只能裁住普通节点：长图继续画到弹层外面，盖住底部「重新生成 / 分享 / 保存」。

本次把小程序画布改成 `<Canvas type="2d">`（同层渲染），用 `SelectorQuery` 取节点、
`canvasToTempFilePath({ canvas })` 导出；绘制适配器与 H5 共用 `webPainter`，
字体栈按端分开。同层画布是普通节点，能被 `.poster-sheet__canvas-box` 与
`scroll-view` 裁住并跟着滚动，底部按钮不再被覆盖。

## 修复内容

- `apps/client/src/components/TripPosterSheet.tsx`
  - 小程序画布从 `Taro.createCanvasContext(CANVAS_ID)` 改为 `type="2d"` 同层画布；
  - 新增 `waitForWeappCanvas()`：`Taro.createSelectorQuery().select('#trip-poster')`
    再 `fields({ node: true })` 轮询等节点就绪；
  - 绘制改用标准 `CanvasRenderingContext2D`，删除只给老版 setter API 用的 `taroPainter`；
  - 导出改为 `Taro.canvasToTempFilePath({ canvas: node, width, height, destWidth, destHeight })`，
    缓冲区仍是 750 逻辑宽 × 实际高度，导出宽度不变；
  - 字体栈按端分开：小程序用 `"PingFang SC", "Microsoft YaHei", sans-serif`，
    H5 保留 `-apple-system` 前缀；
  - H5 的 DOM canvas + `toDataURL` 路径未改，只把等待函数改名为 `waitForH5Canvas`。

## 静态验证（小程序构建产物）

`pnpm --filter @family-trip/client run build:weapp` 通过。构建产物里的关键片段：

```text
apps/client/dist/common.js:
  type:B?"2d":void 0,canvasId:B?void 0:G,id:G
  d().createSelectorQuery().select("#".concat(G)).fields({node:!0}).exec(...)
  canvasToTempFilePath({canvas:s,x:0,y:0,width:T,height:w,destWidth:T,destHeight:w})

apps/client/dist/base.wxml:
  <canvas ... type="{{i.p2}}" ... id="{{i.uid||i.sid}}" ...>

createCanvasContext 在 dist 中的引用数：0
```

即：小程序端传入 `type="2d"` 与 `id="trip-poster"`，绘制前用 SelectorQuery 拿节点，
导出传 `canvas` 而不是 `canvasId`，老版画布 API 已完全移除。

## H5 回归取证（不是小程序真机证据）

探针复用仓库既有脚本（puppeteer + 请求拦截假后端，不依赖真实服务 / 生产数据）：

```bash
# 基线：main @ 651f949（构建 /tmp/ftqa/dist-contain-before）
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-trip-poster-scroll.cjs /tmp/ftqa/dist-contain-before 5317 before
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-trip-poster-save.cjs   /tmp/ftqa/dist-contain-before 5319 before

# 改动后：本工单分支（构建 /tmp/ftqa/dist-contain-after）
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-trip-poster-scroll.cjs /tmp/ftqa/dist-contain-after 5318 after
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-trip-poster-save.cjs   /tmp/ftqa/dist-contain-after 5320 after
```

同一 390×844 视口、同一份假后端、同一主题。H5 的截图在修复前后**逐字节相同**，
说明本次只作用于小程序端的改动没有让 H5 回归；它们不能代替小程序真机验收。

| 场景                             | 基线 main @ 651f949                                             | 改动后（本分支）                                         |
| -------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------- |
| 打开长图弹层（初始位置）         | ![before-top](before-preview-top.png) 预览区可继续下滑          | ![after-top](after-preview-top.png) 与基线一致           |
| 在预览区滚轮向下滚到底           | ![before-scrolled](before-preview-scrolled.png) 整张长图可看到  | ![after-scrolled](after-preview-scrolled.png) 与基线一致 |
| 生成后底部三个操作按钮（同一屏） | ![before-sheet](before-poster-sheet.png) 按钮在弹层内、可见可点 | ![after-sheet](after-poster-sheet.png) 与基线一致        |

探针断言（原始输出见 `before-scroll.json` / `after-scroll.json`、
`before-save.json` / `after-save.json`）：

| 断言                                                           | 基线   | 改动后 |
| -------------------------------------------------------------- | ------ | ------ |
| 滚轮能带动预览（`firstWheel.canvasMoved`，负数=画面向上）      | `-500` | `-500` |
| 滚到底时长图底部可见（`bottomReachable`）                      | true   | true   |
| 长图生成后三个按钮都在视口和弹层内（`inViewport` / `inSheet`） | true   | true   |
| 三个按钮中心 hit-test 命中按钮本身（`hitTest`）                | true   | true   |
| 点「保存」走到下载（`saveTap.downloads`）                      | 1 张   | 1 张   |
| 不支持系统分享时有「保存图片」出口（`shareTap.modal`）         | true   | true   |

## 未验证 / 遗留

- **未验证：小程序真机**。本环境没有微信开发者工具与真机，无法渲染 weapp。因此
  「长图被裁在预览区内、上下可滑、底部按钮常驻可点」和「分享 / 保存能出图（750 逻辑宽）」
  仍需人工在真机走查；本次只验证了小程序编译产物与 H5 回归。
- 小程序同层 2d 画布要求较新的基础库（type="2d" 自 2.9.0 起支持）；项目当前基础库
  版本远高于此，不需要额外降级分支。
- 长图底部画布空白由既有 `estimateHeight` 估算产生，本工单未改动。
