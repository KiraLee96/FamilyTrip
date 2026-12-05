/**
 * 「行程删除后主页仍显示该行程」（feedback-cluster: trip-deleted-tag-still-shown，P2）
 * —— H5 前后对照取证（依赖仓库外的 playwright，见 qa/README.md 的取证约定）
 * ============================================================================
 * 复现场景（不依赖真实后端 / 生产数据，拦截 /api 用假后端）：
 *   A. 主场景：总览页已缓存一趟行程（「青岛看海」）→ 点「下一站」卡进详情 →
 *      「删除行程」并确认 → 应用跳到「行程」tab → 点底部「总览」切回。
 *      基线（main）：总览页 keep-alive 不重拉，已删行程仍留在「下一站」卡、
 *      1 月月份点与预算卡上；本分支：切回时重拉，主页落到「还没有安排」。
 *   B. 刷新失败：同上删行程，但切回总览时让 GET /trips 返回 500。
 *      期望：不保留过期列表，显示错误提示 + 重试；重试（后端恢复）后列表为空。
 *      基线没有「切回刷新」这一步，因此基线既不会报错，也就继续显示已删行程。
 *
 * 用法：
 *   MODE=before BASE_URL=http://127.0.0.1:5317 DIST=<基线 dist-h5> \
 *     OUT_DIR=qa/reports/2026-12-05-trip-deleted-tag NODE_PATH=<playwright dir> \
 *     node qa/probes/2026-12-05-trip-deleted-tag.cjs
 *   MODE=after  BASE_URL=http://127.0.0.1:5318 DIST=<修复后 dist-h5> ...
 */
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = process.env.DIST;
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5317';
const MODE = process.env.MODE || 'before';
const OUT =
  process.env.OUT_DIR || path.join(__dirname, '..', 'reports', '2026-12-05-trip-deleted-tag');
const PORT = Number(new URL(BASE).port || 5317);
const API = 'http://127.0.0.1:5399/api';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAMILY = { id: '200', name: '我的家庭', ownerUserId: '1', memberCount: 2 };
const TRIP = {
  id: '101',
  familyId: '200',
  title: '青岛看海',
  status: 'PLANNED',
  startDate: '2027-01-20',
  endDate: '2027-01-24',
  timezone: 'Asia/Shanghai',
  destinationsJson: [{ name: '青岛' }],
  version: 1,
  memberCount: 2,
  budgetMinor: '0',
};
const MEMBERS = [
  {
    id: '1',
    tripId: '101',
    userId: '1',
    displayName: '小珂',
    role: 'LEADER',
    accessLevel: 'ACTIVE',
  },
];
const WISH = {
  id: 'w1',
  familyId: '200',
  title: '去海边看日出',
  status: 'WANT',
  votes: 2,
  votedByMe: false,
  tags: [],
};

/** 假后端状态：删除后 /trips 返回空；failTrips 模拟「删除后主页刷新失败」 */
let deleted = false;
let failTrips = false;
let calls = [];

function envelope(data) {
  return JSON.stringify({ code: 0, message: 'ok', data });
}

function apiBody(method, p) {
  if (p === '/auth/login')
    return {
      token: 'test-token',
      expiresIn: 3600,
      user: { id: '1', nickname: '小珂' },
      isNewUser: false,
    };
  if (p === '/auth/me') return { user: { id: '1', nickname: '小珂' } };

  if (p === '/families' && method === 'GET') return { items: [FAMILY], meta: { total: 1 } };
  if (p === '/trips' && method === 'GET') {
    if (failTrips)
      return {
        __status: 500,
        __body: JSON.stringify({
          code: 5000,
          message: '服务开小差了，请稍后再试',
          data: null,
          meta: {},
        }),
      };
    return { items: deleted ? [] : [TRIP], meta: { total: deleted ? 0 : 1 } };
  }
  if (/^\/trips\/[^/]+$/.test(p) && method === 'GET')
    return { trip: TRIP, members: MEMBERS, myRole: 'LEADER', myAccessLevel: 'ACTIVE' };
  if (/^\/trips\/[^/]+$/.test(p) && method === 'DELETE') {
    deleted = true;
    return null;
  }
  if (p === '/wishes' && method === 'GET') return { items: [WISH], meta: { total: 1 } };
  if (p === '/checklists/items' && method === 'GET') return [];
  if (p === '/expenses/summary' && method === 'GET')
    return { totalMinor: '0', byOwner: [], byCategory: [] };
  if (p === '/expenses' && method === 'GET') return { items: [], meta: {} };
  if (p === '/itineraries' && method === 'GET') return { items: [], meta: {} };
  if (p === '/media/memories' && method === 'GET') return { items: [], meta: { total: 0 } };
  if (p === '/media' && method === 'GET') return { items: [], meta: {} };
  if (p === '/items' && method === 'GET') return { items: [], meta: {} };
  if (p === '/fx/rate' && method === 'GET') return { rate: '1', tier: 'LIVE' };
  if (p.startsWith('/trips/') && p.endsWith('/invite') && method === 'GET') return { code: 'ABC' };
  return { items: [], meta: {} };
}

function serveStatic(dir) {
  return new Promise((resolve) => {
    const mime = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript',
      '.css': 'text/css',
      '.png': 'image/png',
      '.json': 'application/json',
      '.svg': 'image/svg+xml',
    };
    const server = http.createServer((req, res) => {
      const clean = decodeURIComponent(req.url.split('?')[0]);
      let file = path.join(dir, clean === '/' ? 'index.html' : clean);
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
        file = path.join(dir, 'index.html');
      res.writeHead(200, {
        'Content-Type': mime[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(PORT, () => resolve(server));
  });
}

/** 总览页在 keep-alive 里可能和上一页同时带 .taro_page_show，按页头文字取真实可见那页 */
const homeText = (page) =>
  page.evaluate(() => {
    const pick = () => {
      const pages = [...document.querySelectorAll('.taro_page_show')].filter(
        (e) =>
          e.checkVisibility && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
      );
      const home = pages.find((e) => (e.innerText || '').includes('旅行管家AllInOne'));
      return home || pages[pages.length - 1] || document.body;
    };
    return (pick().innerText || '').replace(/\s+/g, ' ').trim();
  });

const pageText = (page) =>
  page.evaluate(() => {
    const pages = [...document.querySelectorAll('.taro_page_show')].filter(
      (e) => e.checkVisibility && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
    );
    const vis = pages[pages.length - 1] || document.body;
    return (vis.innerText || '').replace(/\s+/g, ' ').trim();
  });

/** 月份时间轴的「有行程」圆点数量（已删行程的月份应随之熄灭） */
const monthDotCount = (page) =>
  page.evaluate(() => {
    const pages = [...document.querySelectorAll('.taro_page_show')].filter(
      (e) => e.checkVisibility && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
    );
    const home = pages.find((e) => (e.innerText || '').includes('旅行管家AllInOne'));
    return home ? home.querySelectorAll('.month-rail__dot--on').length : -1;
  });

async function shot(page, name) {
  const file = path.join(OUT, `${MODE}-${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await serveStatic(DIST);
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'zh-CN',
  });
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`console: ${m.text().slice(0, 200)}`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${String(e).slice(0, 200)}`));

  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const p = u.pathname.replace(/^\/api/, '');
    if (req.method() !== 'OPTIONS' && !p.startsWith('/auth/')) {
      calls.push(`${req.method()} ${p}${u.search}`);
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, body: '' });
    const out = apiBody(req.method(), p);
    return route.fulfill({
      status: out && out.__status ? out.__status : 200,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      body: out && out.__body ? out.__body : envelope(out),
    });
  });

  const result = { mode: MODE, dist: DIST, scenarios: {}, calls: [], consoleErrors };

  async function loadHome() {
    deleted = false;
    failTrips = false;
    calls = [];
    await page.goto('about:blank');
    await page.goto(`${BASE}/#/pages/HomePage`, { waitUntil: 'load', timeout: 60000 });
    await page.getByText('青岛看海').first().waitFor({ timeout: 30000 });
    await sleep(1200);
  }

  async function deleteTripViaUi() {
    await page.getByText('查看行程').first().click();
    await page.getByText('删除行程').waitFor({ timeout: 30000 });
    await sleep(800);
    await shot(page, 'trip-detail');
    await page.getByText('删除行程').click();
    await sleep(600);
    await shot(page, 'confirm-delete');
    await page.getByText('删除', { exact: true }).last().click({ timeout: 8000 });
    await sleep(2000);
    await shot(page, 'trips-tab-after-delete');
    return { afterDelete: await pageText(page) };
  }

  async function backToHomeTab() {
    const tab = page.locator('.weui-tabbar__item', { hasText: '总览' });
    await tab.first().click({ timeout: 20000 });
    await sleep(2200);
  }

  // ── 场景 A：删除后切回总览 → 已删行程应消失 ────────────────────
  await loadHome();
  result.scenarios.main = { homeBefore: await homeText(page), monthDotBefore: await monthDotCount(page) };
  await shot(page, 'home-with-trip');
  const del = await deleteTripViaUi();
  result.scenarios.main.afterDelete = del.afterDelete;
  await backToHomeTab();
  result.scenarios.main.homeAfter = await homeText(page);
  result.scenarios.main.monthDotAfter = await monthDotCount(page);
  result.scenarios.main.deletedTripStillShown = result.scenarios.main.homeAfter.includes('青岛看海');
  await shot(page, 'home-after-delete');

  // ── 场景 B：删除后切回总览时刷新失败 → 错误提示 + 重试 ─────────
  await loadHome();
  result.scenarios.refreshFail = { homeBefore: await homeText(page) };
  await deleteTripViaUi();
  failTrips = true;
  await backToHomeTab();
  result.scenarios.refreshFail.homeAfterFail = await homeText(page);
  result.scenarios.refreshFail.showsError = /重试/.test(
    result.scenarios.refreshFail.homeAfterFail,
  );
  result.scenarios.refreshFail.staleTripStillShown =
    result.scenarios.refreshFail.homeAfterFail.includes('青岛看海');
  await shot(page, 'home-refresh-failed');
  failTrips = false;
  const retry = page.getByText('重试', { exact: true }).last();
  if (await retry.count()) {
    await retry.click({ timeout: 8000 }).catch(() => {});
    await sleep(2200);
  }
  result.scenarios.refreshFail.homeAfterRetry = await homeText(page);
  await shot(page, 'home-retry-ok');

  result.calls = calls;
  console.log(JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(OUT, `${MODE}.json`), JSON.stringify(result, null, 2));

  await browser.close();
  server.close();
})().catch((e) => {
  console.error('FAILED', e);
  process.exit(1);
});
