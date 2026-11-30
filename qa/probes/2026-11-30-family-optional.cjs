/**
 * 「新建家庭改为可选」前后对比取证（2026-11-30，P3）
 * ============================================================================
 * 用法（依赖仓库外的 puppeteer）：
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-11-30-family-optional.cjs <distDir> <port> <prefix>
 * 例：
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-11-30-family-optional.cjs /tmp/ftqa/dist-family-before 5421 before
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-11-30-family-optional.cjs /tmp/ftqa/dist-family-after 5423 after
 *
 * 用请求拦截模拟一个「新用户，一个家庭都还没有」的后端，驱动真实 H5 产物：
 *   1. 新建行程：填标题 → 点创建。
 *      基线：被「还没有家庭，请先到「我的」页创建或加入一个」挡住；
 *      本分支：自动建「我的家庭」→ 行程创建成功，进入邀请步骤。
 *   2. 提心愿：打开抽屉 → 填心愿 → 提交。
 *      基线：被「还没有家庭，先去「我的」页创建或加入一个」挡住；
 *      本分支：自动建「我的家庭」→ 心愿入池。
 *
 * 不是单元测试，是取证：截图 + 页面文案 + 实际请求序列一起落盘。
 */
const puppeteer = require('puppeteer');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = process.argv[2];
const PORT = Number(process.argv[3] || 5420);
const PREFIX = process.argv[4] || 'before';
const OUT = path.join(__dirname, '..', 'reports', '2026-11-30-family-optional');
const API = 'http://127.0.0.1:5399/api';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = { families: [], trips: [], wishes: [], checklists: [] };
let calls = [];

function apiData(method, p, body) {
  if (p === '/auth/login') {
    return {
      token: 'test-token',
      expiresIn: 3600,
      user: { id: '1', nickname: '小珂' },
      isNewUser: true,
    };
  }
  if (p === '/auth/me') return { user: { id: '1', nickname: '小珂' } };
  if (p === '/families' && method === 'GET') return { items: state.families, meta: {} };
  if (p === '/families' && method === 'POST') {
    const family = {
      id: '10',
      name: body.name || '我的家庭',
      ownerUserId: '1',
      memberCount: 1,
      inviteCode: 'ABC12345',
    };
    state.families.push(family);
    return { family };
  }
  if (p === '/trips' && method === 'GET') return { items: state.trips, meta: {} };
  if (p === '/trips' && method === 'POST') {
    const trip = {
      id: '101',
      familyId: body.familyId,
      title: body.title,
      status: 'DRAFT',
      startDate: body.startDate || null,
      endDate: body.endDate || null,
      timezone: 'Asia/Shanghai',
      destinations: body.destinations || [],
      version: 1,
      memberCount: 1,
    };
    state.trips.push(trip);
    return { trip };
  }
  if (p === '/trips/101/invite') {
    return { tripId: '101', inviteCode: 'TRIP1234' };
  }
  if (p === '/wishes' && method === 'GET') return { items: state.wishes, meta: {} };
  if (p === '/wishes' && method === 'POST') {
    const wish = {
      id: `w${state.wishes.length + 1}`,
      familyId: body.familyId,
      title: body.title,
      description: body.description,
      status: 'WANT',
      voteCount: 0,
      priority: 0,
      createdAt: new Date().toISOString(),
    };
    state.wishes.push(wish);
    return { wish };
  }
  if (p.startsWith('/checklists/items') && method === 'GET') return [];
  if (p.startsWith('/checklists/items') && method === 'POST') {
    return { id: `c${state.checklists.length + 1}`, version: 1 };
  }
  return { items: [], meta: {} };
}

function serveStatic(dir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const clean = decodeURIComponent(req.url.split('?')[0]);
      let file = path.join(dir, clean === '/' ? 'index.html' : clean);
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dir, 'index.html');
      const ext = path.extname(file);
      const mime =
        { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png' }[ext] ||
        'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(PORT, () => resolve(server));
  });
}

async function clickText(page, text) {
  const clicked = await page.evaluate((needle) => {
    // 取「文本最短」的匹配元素 —— 外层卡片也包含按钮文案，点外层等于没点。
    const el = [...document.querySelectorAll('taro-view-core, taro-button-core')]
      .filter((e) => (e.innerText || '').trim().includes(needle))
      .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length)[0];
    if (!el) return false;
    el.click();
    return true;
  }, text);
  if (!clicked) throw new Error(`找不到可点击元素：${text}`);
  await sleep(600);
}

function pageText(page) {
  return page.evaluate(() => {
    const vis = [...document.querySelectorAll('.taro_page_show')].pop();
    return ((vis || document.body).innerText || '').replace(/\s+/g, ' ').trim();
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await serveStatic(DIST);
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith(API + '/') && url !== API) return req.continue();
    let body = {};
    try {
      body = req.postData() ? JSON.parse(req.postData()) : {};
    } catch {
      body = {};
    }
    const p = new URL(url).pathname.replace(/^\/api/, '');
    if (req.method() !== 'OPTIONS' && !p.startsWith('/auth/')) calls.push(`${req.method()} ${p}`);
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Request-Id',
      'Content-Type': 'application/json',
    };
    if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors, body: '' });
    const data = apiData(req.method(), p, body);
    req.respond({ status: 200, headers: cors, body: JSON.stringify({ code: 0, message: 'ok', data }) });
  });

  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push('console: ' + m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e).slice(0, 200)));

  const result = { prefix: PREFIX, dist: DIST, scenarios: {} };

  async function shot(name) {
    const file = path.join(OUT, `${PREFIX}-${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    return file;
  }

  // ── 场景 1：没有家庭时新建行程 ──────────────────────────────
  calls = [];
  await page.goto(`http://127.0.0.1:${PORT}/#/pages/TripCreatePage`, { waitUntil: 'load', timeout: 30000 });
  await sleep(2200);
  await shot('trip-empty');
  const tripEmptyText = await pageText(page);

  await page.type('input.weui-input', '周末去海边');
  await clickText(page, '创建行程');
  await sleep(1600);
  await shot('trip-submit');
  const tripSubmitText = await pageText(page);
  result.scenarios.trip = {
    emptyText: tripEmptyText.slice(0, 300),
    submitText: tripSubmitText.slice(0, 400),
    calls: [...calls],
    families: state.families.map((f) => f.name),
    trips: state.trips.map((t) => ({ title: t.title, familyId: t.familyId })),
  };

  // ── 场景 2：没有家庭时提心愿 ────────────────────────────────
  // 重置模拟后端，确保这一场仍然是「一个家庭都没有」的新用户。
  state.families.length = 0;
  state.trips.length = 0;
  state.wishes.length = 0;
  state.checklists.length = 0;
  calls = [];
  await page.goto(`http://127.0.0.1:${PORT}/#/pages/WishPoolPage`, { waitUntil: 'load', timeout: 30000 });
  await sleep(2200);
  await shot('wish-empty');
  const wishEmptyText = await pageText(page);

  await clickText(page, '提心愿');
  await page.type('.sheet input.weui-input', '带孩子赶海捡贝壳');
  await clickText(page, '放进心愿池');
  await sleep(1600);
  await shot('wish-submit');
  const wishSubmitText = await pageText(page);
  result.scenarios.wish = {
    emptyText: wishEmptyText.slice(0, 300),
    submitText: wishSubmitText.slice(0, 400),
    calls: [...calls],
    families: state.families.map((f) => f.name),
    wishes: state.wishes.map((w) => ({ title: w.title, familyId: w.familyId })),
  };

  // ── 场景 3：「我的」页仍保留主动建家入口 ──────────────────────
  state.families.length = 0;
  state.wishes.length = 0;
  calls = [];
  await page.goto(`http://127.0.0.1:${PORT}/#/pages/ProfilePage`, { waitUntil: 'load', timeout: 30000 });
  await sleep(2200);
  await shot('profile-empty');
  result.scenarios.profile = {
    text: (await pageText(page)).slice(0, 400),
    calls: [...calls],
  };

  result.consoleErrors = consoleErrors;
  fs.writeFileSync(path.join(OUT, `${PREFIX}-result.json`), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));

  await browser.close();
  server.close();
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
