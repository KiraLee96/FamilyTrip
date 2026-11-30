/**
 * QA probe（2026-11-30）—— 物品清单批量导入自动分类
 * ============================================================================
 * 反馈：物品清单页批量导入多条物品后，需要手动逐条分类。
 * 目标：粘贴的多条物品按类型自动归入对应分类；认不出的落「未分类」，且可手动调整。
 *
 * 同一场景（Mock 数据、390×844、默认浅色主题、同一段 9 条混合清单）：
 *   物品清单页 → 新建一套清单 → 粘贴 9 条 → 创建 → 展开新卡片
 *
 * 断言：
 *   after  —— 9 条按 证件/电子/衣物/洗护/药品/食品/母婴/其他/未分类 分组；
 *             「神秘道具」可点「改类型」手动移到「其他」，移动后不再有未分类分组。
 *   before —— 基线没有自动分类：9 条全部落「未分类」，也没有「改类型」入口。
 *
 * 运行前提：
 *   1. 以 Mock 模式构建 H5：API_BASE_URL= pnpm --filter @family-trip/client run build:h5
 *      注意：Linux 大小写敏感，Taro 4 找的是小写 `src/app.tsx`，仓库文件是 `App.tsx`；
 *      构建前临时 `ln -s App.tsx app.tsx`，构建完删掉（不要提交）。
 *   2. 依赖仓库外的 playwright：NODE_PATH=<playwright node_modules>。
 *
 * 用法：
 *   NODE_PATH=/tmp/ui-shot/node_modules node qa/probes/2026-11-30-packing-import-auto-category.cjs <distDir> <port> before
 *   NODE_PATH=/tmp/ui-shot/node_modules node qa/probes/2026-11-30-packing-import-auto-category.cjs <distDir> <port> after
 *
 * 产出：qa/reports/2026-11-30-packing-import-auto-category/<prefix>-*.png
 */

const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = process.argv[2];
const PORT = Number(process.argv[3] || 5317);
const PREFIX = process.argv[4] || 'after';
const OUT = path.join(__dirname, '..', 'reports', '2026-11-30-packing-import-auto-category');
const BASE = `http://127.0.0.1:${PORT}`;
const NAME = '自动分类取证';
const ITEMS = [
  '身份证',
  '充电宝',
  '袜子 x3',
  '防晒霜',
  '晕车药',
  '牛奶',
  '纸尿裤',
  '雨伞',
  '神秘道具',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let file = path.join(
        DIST,
        req.url === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]),
      );
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        file = path.join(DIST, 'index.html');
      }
      const ext = path.extname(file);
      const mime =
        {
          '.html': 'text/html; charset=utf-8',
          '.js': 'application/javascript',
          '.css': 'text/css',
          '.png': 'image/png',
          '.woff': 'font/woff',
          '.woff2': 'font/woff2',
        }[ext] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

function groupOf(card, name) {
  return card.locator('.cl-group').filter({ hasText: new RegExp('^' + name) }).first();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await serve();
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'zh-CN',
  });
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[console.error]', m.text());
  });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));

  await page.goto(`${BASE}/#/pages/ItemsPage`, { waitUntil: 'networkidle' });
  await page.getByText('新建一套清单', { exact: true }).waitFor({ timeout: 30000 });
  await sleep(500);
  await page.screenshot({ path: path.join(OUT, `${PREFIX}-items-page.png`) });

  await page.getByText('新建一套清单', { exact: true }).click();
  await page.locator('input[placeholder="如：家庭出行常用"]').fill(NAME);
  await page.locator('textarea[placeholder^="身份证"]').fill(ITEMS.join('\n'));
  await sleep(300);
  await page.screenshot({ path: path.join(OUT, `${PREFIX}-create-form.png`) });

  await page.getByText('创建清单', { exact: true }).click();
  await page.getByText(NAME, { exact: true }).waitFor({ timeout: 20000 });
  await sleep(3200); // 等创建成功的 toast 消失，避免遮住卡片

  const card = page.locator('.cl-card').filter({ hasText: NAME }).first();
  await card.locator('.cl-card__head').click();
  // 「粘贴一段清单」这个 Text 里还带 📋 图标，不能用 exact 匹配
  await page.locator('.cl-link').filter({ hasText: '粘贴一段清单' }).first().waitFor({ timeout: 15000 });
  await sleep(600);

  const groups = await card.locator('.cl-group__title').allInnerTexts();
  console.log(`[${PREFIX}] groups:`, JSON.stringify(groups));
  fs.writeFileSync(path.join(OUT, `${PREFIX}-card.txt`), await card.innerText());

  if (PREFIX === 'after') {
    for (const g of ['证件', '电子', '衣物', '洗护', '药品', '食品', '母婴', '其他', '未分类']) {
      if (!groups.some((t) => t.trim().startsWith(g))) throw new Error(`missing group ${g}`);
    }
    const expectPairs = [
      ['身份证', '证件'],
      ['充电宝', '电子'],
      ['袜子', '衣物'],
      ['防晒霜', '洗护'],
      ['晕车药', '药品'],
      ['牛奶', '食品'],
      ['纸尿裤', '母婴'],
      ['雨伞', '其他'],
      ['神秘道具', '未分类'],
    ];
    for (const [item, group] of expectPairs) {
      const txt = await groupOf(card, group).innerText();
      if (!txt.includes(item)) throw new Error(`${item} 不在「${group}」分组：${txt}`);
    }
    await card.screenshot({ path: path.join(OUT, `${PREFIX}-card.png`) });

    // 手动调整：自动认不出的「神秘道具」从「未分类」移到「其他」
    const row = card.locator('.cl-item').filter({ hasText: '神秘道具' }).first();
    await row.getByText('改类型', { exact: true }).click();
    await card.locator('.cl-item__cat-picker').waitFor({ timeout: 10000 });
    await sleep(300);
    await card.screenshot({ path: path.join(OUT, `${PREFIX}-adjust-picker.png`) });
    await card.locator('.cl-item__cat-picker').getByText('其他', { exact: true }).click();
    await sleep(3200); // 等保存 + 同步 toast 消失
    fs.writeFileSync(path.join(OUT, `${PREFIX}-card-after-adjust.txt`), await card.innerText());
    const otherText = await groupOf(card, '其他').innerText();
    if (!otherText.includes('神秘道具')) throw new Error('手动改类型后神秘道具不在「其他」');
    const groups2 = await card.locator('.cl-group__title').allInnerTexts();
    if (groups2.some((t) => t.trim().startsWith('未分类'))) {
      throw new Error('手动改类型后仍有未分类分组');
    }
    await card.screenshot({ path: path.join(OUT, `${PREFIX}-card-after-adjust.png`) });
  } else {
    // 基线：没有自动分类，9 条全部落「未分类」（也没有「改类型」入口）
    const txt = await groupOf(card, '未分类').innerText();
    for (const item of ['身份证', '充电宝', '袜子', '防晒霜', '晕车药', '牛奶', '纸尿裤', '雨伞', '神秘道具']) {
      if (!txt.includes(item)) throw new Error(`${item} 不在「未分类」：${txt}`);
    }
    const editCount = await card.getByText('改类型', { exact: true }).count();
    if (editCount !== 0) throw new Error(`基线不应出现「改类型」入口，实际 ${editCount} 个`);
    await card.screenshot({ path: path.join(OUT, `${PREFIX}-card.png`) });
  }

  console.log(`[${PREFIX}] done → ${OUT}`);
  await browser.close();
  server.close();
})().catch((e) => {
  console.error('FAILED:', e);
  // 失败时直接退出：浏览器/静态服务还开着的话，脚本会永远挂着不结束
  process.exit(1);
});
