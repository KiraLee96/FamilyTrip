# 物品清单批量导入自动分类 · 前后对比取证

- **基线**：`main@50f0b83`（改动前）
- **改动后**：`13c5bba`（`feat(client): 物品清单批量导入按类型自动归类`）及其后的取证提交
- **场景**：物品清单页 → 新建一套清单 → 粘贴同一段 9 条混合物品 → 创建 → 展开新卡片
- **粘贴内容**：身份证、充电宝、袜子 x3、防晒霜、晕车药、牛奶、纸尿裤、雨伞、神秘道具
- **环境**：Taro H5 Mock 模式构建、390×844 视口、deviceScaleFactor 2、默认浅色主题；前后两端用同一脚本、同一份数据，只有代码版本不同

## 结论

| 场景                   | 改动前（`main@50f0b83`）                         | 改动后（本 PR）                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 批量粘贴 9 条后的分组  | ![before-card](before-card.png) 全部落「未分类」 | ![after-card](after-card.png) 按 证件 / 电子 / 衣物 / 洗护 / 药品 / 食品 / 母婴 / 其他 分组，认不出的「神秘道具」落「未分类」                                                        |
| 识别不了的物品手动调整 | 基线没有改类型入口                               | ![after-adjust-picker](after-adjust-picker.png) 点「改类型」→「改到 [其他]」→ ![after-card-after-adjust](after-card-after-adjust.png) 「神秘道具」移入「其他」（其他 2、未分类消失） |

两端创建表单的输入一致（同样 9 条）：`before-create-form.png` / `after-create-form.png`。
分组文本的机器可读留档：`before-card.txt` / `after-card.txt` / `after-card-after-adjust.txt`。

断言结果（脚本内置）：

```text
[before] groups: ["未分类\n9"]
[before] done
[after]  groups: ["证件\n1","电子\n1","衣物\n1","洗护\n1","药品\n1","食品\n1","母婴\n1","其他\n1","未分类\n1"]
[after]  done
```

- 改动前：9 条全部「未分类」，且卡片里没有「改类型」入口。
- 改动后：9 条按类型自动归组；「神秘道具」在「未分类」；手动改到「其他」后保存成功、未分类分组消失。
- 改动前/后都没有控制台报错或页面异常。

## 复跑方式

1. 以 Mock 模式构建 H5（两端各自构建）：

   ```bash
   API_BASE_URL= pnpm --filter @family-trip/client run build:h5
   ```

   ⚠️ 本机 Linux 大小写敏感，Taro 4 解析入口用的是小写 `src/app.tsx`，而仓库文件是 `src/App.tsx`。取证时需临时 `ln -s App.tsx app.tsx`，构建完删除；该临时软链**没有进仓库**。

2. 用仓库外的 playwright 跑脚本（脚本自带静态服务，端口自选）：

   ```bash
   NODE_PATH=<playwright node_modules> \
     node qa/probes/2026-11-30-packing-import-auto-category.cjs <distDir> 5317 before
   NODE_PATH=<playwright node_modules> \
     node qa/probes/2026-11-30-packing-import-auto-category.cjs <distDir> 5318 after
   ```

3. 图片和断言文本会写到本目录。
