/**
 * QA probe（2026-12-10）—— 物品清单：待办/携带、分组保留、物品改名
 * ============================================================================
 * 反馈（issue #32）：清单项要区分「要做的事」/「要带的东西」，支持分组；
 *   引用他人清单后分组结构保持不变；新增项可加分组；物品可编辑名称并保存。
 *
 * 同一场景（真后端内存驱动、390×844、默认浅色主题、同一套种子数据）：
 *   1. 打开「青岛看海」行程的清单 tab（初始为空）
 *   2. 从长期清单引用「家庭出行常用」（条目带 证件/电子/衣物/洗护/其他 分组）
 *   3. 新增一条「创可贴 x2」，分组选「药品」
 *   4. 把「身份证」改名成「身份证（孩子）」并刷新页面验证已保存
 *
 * 断言：
 *   after  —— 引用后按分组展示（5 个分组，物品各归其组）；新增项落在所选分组；
 *             改名保存后刷新仍在；物品清单页的模板条目也可改名。
 *   before —— 引用后是平铺列表（无分组标题），没有「改名」入口，也没有分组选择。
 *
 * 运行前提：
 *   1. 本地真后端（内存驱动，勿动 :3000/:5050）：
 *        PORT=34571 pnpm --filter @family-trip/server exec tsx src/main.ts
 *   2. 客户端 H5 以该后端为 API 基址构建（构建期常量）：
 *        API_BASE_URL=http://127.0.0.1:34571/api pnpm --filter @family-trip/client run build:h5
 *   3. 依赖仓库外的 playwright：
 *        NODE_PATH=/tmp/ui-shot/node_modules node qa/probes/2026-12-10-packing-list-grouping.cjs \
 *          apps/client/dist-h5 5199 before
 *
 * 产出：qa/reports/2026-12-10-packing-list-grouping/<prefix>-*.png / *.txt
 */

const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = process.argv[2];
const PORT = Number(process.argv[3] || 5199);
const PREFIX = process.argv[4] || 'after';
const API = process.argv[5] || 'http://127.0.0.1:34571/api';
const OUT = path.join(__dirname, '..', 'reports', '2026-12-10-packing-list-grouping');
const BASE = `http://127.0.0.1:${PORT}`;
const TEMPLATE_NAME = '家庭出行常用';
const TEMPLATE_ITEMS = [
  { name: '身份证', quantity: 1, category: '证件' },
  { name: '充电宝', quantity: 2, category: '电子' },
  { name: '冲锋衣', quantity: 1, category: '衣物' },
  { name: '防晒霜', quantity: 1, category: '洗护' },
  { name: '雨伞', quantity: 1, category: '其他' },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 静态服务（H5 是 hash 路由，所有路径回落 index.html） */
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

/** 调真后端建种子：用户 / 家庭 / 行程 / 带分组的长期清单 */
async function call(method, apiPath, body, token) {
  const res = await fetch(`${API}${apiPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const envelope = await res.json();
  if (envelope.code !== 0) {
    throw new Error(`${method} ${apiPath} → code=${envelope.code} ${envelope.message}`);
  }
  return envelope.data;
}

async function seed() {
  const login = await call('POST', '/auth/login', { code: `probe-${Date.now()}` });
  const token = login.token;
  const family = await call(
    'POST',
    '/families',
    { name: '我们家', displayName: '妈妈' },
    token,
  );
  const familyId = family.family.id;
  const trip = await call(
    'POST',
    '/trips',
    {
      familyId,
      title: '青岛看海',
      startDate: '2026-12-20',
      endDate: '2026-12-23',
      destinations: [{ name: '青岛' }],
    },
    token,
  );
  await call(
    'POST',
    '/checklists/templates',
    {
      familyId,
      name: TEMPLATE_NAME,
      scope: 'SHARED',
      items: TEMPLATE_ITEMS,
    },
    token,
  );
  return { token, user: login.user, familyId, tripId: trip.trip.id };
}

function groupOf(page, name) {
  return page.locator('.check-group').filter({ hasText: new RegExp('^' + name) }).first();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { token, tripId } = await seed();
  const server = await serve();
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'zh-CN',
  });
  // 直接带上种子用户的登录态（Taro H5 的 storage 格式：{data}）
  await context.addInitScript(
    ({ t }) => localStorage.setItem('auth_token', JSON.stringify({ data: t })),
    { t: token },
  );
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[console.error]', m.text());
  });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));

  // ── 行程清单：引用带分组的长期清单 ─────────────────────────
  await page.goto(`${BASE}/#/pages/TripDetailPage?id=${tripId}&tab=checklist`, {
    waitUntil: 'networkidle',
  });
  await page.getByText('从长期清单引用', { exact: true }).waitFor({ timeout: 30000 });
  await sleep(600);
  await page.screenshot({ path: path.join(OUT, `${PREFIX}-trip-empty.png`) });

  await page.getByText('从长期清单引用', { exact: true }).click();
  await page
    .locator('.pick-row')
    .filter({ hasText: TEMPLATE_NAME })
    .first()
    .click();
  await sleep(2800); // 等「已加入 5 项」toast 消失
  await page.screenshot({ path: path.join(OUT, `${PREFIX}-trip-applied.png`) });
  const listText = await page.locator('.tabs ~ *').first().innerText().catch(() => '');
  const bodyText = await page.locator('body').innerText();
  fs.writeFileSync(path.join(OUT, `${PREFIX}-trip-applied.txt`), bodyText);

  const groupTitles = await page.locator('.check-group__title').allInnerTexts();
  console.log(`[${PREFIX}] group titles:`, JSON.stringify(groupTitles));
  const renameCount = await page.getByText('改名', { exact: true }).count();
  console.log(`[${PREFIX}] rename entries:`, renameCount);
  void listText;

  // 分组选择胶囊（新增项时可选分组）—— 基线不存在
  const addCard = page.locator('.card').last();
  const groupChipCount = await addCard.getByText('药品', { exact: true }).count();
  console.log(`[${PREFIX}] group chip「药品」:`, groupChipCount);
  await addCard.screenshot({ path: path.join(OUT, `${PREFIX}-trip-add-card.png`) });

  if (PREFIX === 'after') {
    // ① 引用后分组结构保留
    for (const [group, item] of [
      ['证件', '身份证'],
      ['电子', '充电宝'],
      ['衣物', '冲锋衣'],
      ['洗护', '防晒霜'],
      ['其他', '雨伞'],
    ]) {
      const txt = await groupOf(page, group).innerText();
      if (!txt.includes(item)) throw new Error(`${item} 不在「${group}」分组：${txt}`);
    }

    // ② 新增项可加分组
    await addCard.getByText('药品', { exact: true }).click();
    await addCard
      .locator('input[placeholder="添加这次专属的物品，如：防晒霜"]')
      .fill('创可贴 x2');
    await addCard.getByText('添加', { exact: true }).click();
    await sleep(2800);
    const medText = await groupOf(page, '药品').innerText();
    if (!medText.includes('创可贴')) throw new Error(`新增项不在「药品」分组：${medText}`);

    // ③ 改名并保存生效（刷新后仍在）
    const row = page.locator('.check').filter({ hasText: '身份证' }).first();
    await row.getByText('改名', { exact: true }).click();
    await page.locator('.check-rename__input input').fill('身份证（孩子）');
    await page.locator('.check-rename').getByText('保存', { exact: true }).click();
    await sleep(2800);
    if ((await page.getByText('身份证（孩子）', { exact: true }).count()) === 0) {
      throw new Error('改名后列表里没有「身份证（孩子）」');
    }
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('从长期清单引用', { exact: true }).waitFor({ timeout: 30000 });
    await sleep(800);
    if ((await page.getByText('身份证（孩子）', { exact: true }).count()) === 0) {
      throw new Error('刷新后「身份证（孩子）」丢失，改名没有保存');
    }
    await page.screenshot({ path: path.join(OUT, `${PREFIX}-trip-renamed.png`) });

    // ④ 物品清单页：模板条目也能改名
    await page.goto(`${BASE}/#/pages/ItemsPage`, { waitUntil: 'networkidle' });
    await page.getByText(TEMPLATE_NAME, { exact: true }).waitFor({ timeout: 30000 });
    const card = page.locator('.cl-card').filter({ hasText: TEMPLATE_NAME }).first();
    await card.locator('.cl-card__head').click();
    const tplRow = card.locator('.cl-item').filter({ hasText: '充电宝' }).first();
    await tplRow.getByText('改名', { exact: true }).click();
    await card.locator('.cl-item__rename-input input').fill('充电宝（大）');
    await card.locator('.cl-item__rename-row').getByText('保存', { exact: true }).click();
    await sleep(3200); // 等保存 + 同步行程的 toast
    if ((await card.getByText('充电宝（大）', { exact: true }).count()) === 0) {
      throw new Error('模板条目改名后没有「充电宝（大）」');
    }
    await card.screenshot({ path: path.join(OUT, `${PREFIX}-items-renamed.png`) });
  } else {
    // 基线：引用后平铺、无分组、无改名、无分组选择
    if (groupTitles.length !== 0) {
      throw new Error(`基线不应有分组标题，实际 ${JSON.stringify(groupTitles)}`);
    }
    for (const item of ['身份证', '充电宝', '冲锋衣', '防晒霜', '雨伞']) {
      if (!bodyText.includes(item)) throw new Error(`基线引用后缺少 ${item}`);
    }
    if (renameCount !== 0) throw new Error(`基线不应有「改名」入口，实际 ${renameCount} 个`);
    if (groupChipCount !== 0) throw new Error('基线新增项不应有分组选择（药品）');
    await page.screenshot({ path: path.join(OUT, `${PREFIX}-trip-flat.png`) });

    await page.goto(`${BASE}/#/pages/ItemsPage`, { waitUntil: 'networkidle' });
    await page.getByText(TEMPLATE_NAME, { exact: true }).waitFor({ timeout: 30000 });
    const card = page.locator('.cl-card').filter({ hasText: TEMPLATE_NAME }).first();
    await card.locator('.cl-card__head').click();
    if ((await card.locator('.cl-item__rename').count()) !== 0) {
      throw new Error('基线模板条目不应有「改名」入口');
    }
    await card.screenshot({ path: path.join(OUT, `${PREFIX}-items-card.png`) });
  }

  console.log(`[${PREFIX}] done → ${OUT}`);
  await browser.close();
  server.close();
})().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
