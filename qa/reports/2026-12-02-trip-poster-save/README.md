# 行程长图保存 / 转发 · 前后对比取证（2026-12-02，P2 反馈 #13）

## 结论

反馈「长图生成后保存到相册 / 转发没反应或失败」在代码里对应四条会**静默失败或无响应**的路径；
另有一条是微信后台配置问题，代码无法兜底（见文末「未验证」）：

1. **相册权限被拒后没有出口**：微信的授权框只弹一次，用户此前点过「拒绝」之后
   `saveImageToPhotosAlbum` 每次都直接 fail。旧代码只弹一句「保存失败，请允许相册权限后重试」，
   没有「去设置」的入口 —— 用户卡死在这里。
2. **转发失败没有下一步**：旧版微信没有 `showShareImageMenu`（2.14.4 起才有），
   旧代码 catch 后仍然调同样会失败的保存；用户只看到一闪而过的 toast。
3. **转发不可用时只说「请先保存」，不给保存按钮**（H5 端同样只说一句话）。
4. **生成失败 / 导出卡住时按钮全灰且挂空 `onClick`**：`imagePath` 为空时点「保存/分享」
   完全没反应，正是反馈里的「操作无响应」。导出还缺超时，`ctx.draw` 回调不回来时弹层会永远停在「生成中…」。

## 复现与取证

探针：`qa/probes/2026-12-02-trip-poster-save.cjs`（puppeteer 请求拦截伪造后端，不依赖真实服务与生产数据；
用 3 天 × 3 条安排拼出一张约 1500 逻辑像素高的长图）。

```bash
# 基线（main @ b62a658）与修复分支各构建一份 H5（API_BASE_URL 指向被拦截的假后端，端口 5399）
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-trip-poster-save.cjs /tmp/ftqa/dist-poster-before 5317 before
NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-trip-poster-save.cjs /tmp/ftqa/dist-poster-after  5318 after
```

| 场景（390×844、同一份假后端、同一主题）   | 修复前（HEAD b62a658）                              | 修复后                                                    |
| ----------------------------------------- | --------------------------------------------------- | --------------------------------------------------------- |
| 长图弹层：三个操作按钮可达性              | ![before](before-poster-sheet.png)                  | ![after](after-poster-sheet.png)                          |
| 长图已生成 → 点「分享」（无系统分享面板） | ![before](before-share-fallback.png) 只闪一句 toast | ![after](after-share-fallback.png) 弹窗给「保存图片」出口 |

探针断言（`before.json` / `after.json` 为原始输出）：

- 390×844 下三个按钮都在弹层可视区内，中心点 hit-test 命中按钮本身（`inSheet` / `hitTest` 均为 true）；
- 点「保存」走真实触摸坐标，`before` / `after` 都到达下载锚点（dataURL 490–515 KB，反证图片非空）；
  文件名 `before` 为 `威海看海-行程安排.png`，`after` 改为按封面标题生成 `威海看海-行程长图.png`；
- 点「分享」（`navigator.share` 置为不可用）：`before` 只有 1 句 toast、无下一步；
  `after` 弹出「当前浏览器不能直接分享长图」+「保存图片」，点「保存图片」真的触发下载。

## 修复内容

- `components/TripPosterSheet.tsx`
  - 相册权限被拒 → 「去设置」确认框 → `openSetting` → 回来自动重试一次保存；
  - `showShareImageMenu` 不可用 / 转发失败 → 明确说明 + 「保存图片」一键兜底；用户自己取消静默处理；
  - 生成失败不再把 `canvasToTempFilePath` 之类技术文案抛给用户，改为「点重新生成再试一次」；
  - `ctx.draw` 等待最多 3 秒、导出最多 10 秒：回调不回来也不会永远停在「生成中…」；
  - 长图没生成好时点「保存/分享」给明确提示，不再挂空 `onClick`；
  - H5 下载锚点先挂进文档再点（Safari 对游离节点不触发下载），文件名带自定义封面标题。
- `utils/posterShare.ts` + `utils/__tests__/posterShare.test.ts`
  - 把「权限被拒 / 隐私指引未声明 / 用户取消 / 未知失败」的判定与文案收成纯函数并单测（12 条）。

## 未验证 / 遗留

- **未验证：小程序真机**。本环境没有微信开发者工具与真机，`saveImageToPhotosAlbum` 授权链路、
  `openSetting` 回跳、`showShareImageMenu` 面板只能人工走查（需覆盖：首次允许 / 首次拒绝后去设置 / 旧版微信）。
- 若真机仍报 `saveImageToPhotosAlbum:fail api scope is not declared in the privacy agreement`，
  说明微信公众平台的《用户隐私保护指引》没有声明「相册（仅写入）」—— 这是后台配置，
  代码侧无法代劳；此时 App 会给出「可以先截屏保存」的说明，不再显示「无响应」。
- 超长行程（画布估算高度上限 6000）在部分机型上仍可能受微信画布尺寸上限影响；
  现在会落到「长图没有生成成功，请点重新生成」的可读提示。
