/**
 * 行程详情页白屏 —— 前后对比取证（2026-11-30，P0）
 * ============================================================================
 * 复现场景（不依赖真实后端 / 生产数据）：
 *   1. 用 `API_BASE_URL=http://127.0.0.1:5399/api` 构建 H5（同生产走 http adapter）；
 *   2. 脚本用 puppeteer 请求拦截伪造一个「旧版回忆快照」：snapshot 缺 memberNames
 *      字段（memory_archive.snapshot_json 是不可变 JSON，历史快照可能缺新字段）；
 *   3. 打开 `#/pages/TripDetailPage?id=101&tab=memory`（回忆墙档案卡的落点）。
 *
 * 修复前：MemoryCard 在 render 期 `.length` 解引用 undefined → React 卸载整页 →
 *   正文长度 0（整页白屏）。修复后：正常渲染回忆卡 / 或错误提示 + 重试。
 *
 * 用法（依赖仓库外的 puppeteer）：
 *   node qa/probes/2026-11-30-trip-detail-white-screen.cjs <distDir> <port> <prefix>
 * 例：
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-11-30-trip-detail-white-screen.cjs \
 *     /tmp/ftqa/dist-before 5317 before
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-11-30-trip-detail-white-screen.cjs \
 *     /tmp/ftqa/dist-after 5318 after
 * 产物落在 qa/reports/2026-11-30-trip-detail-white-screen/（本目录截图即由此脚本生成）。
 */
const puppeteer = require('puppeteer');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = process.argv[2];
const PORT = Number(process.argv[3] || 5317);
const PREFIX = process.argv[4] || 'before';
const OUT = path.join(__dirname, '..', 'reports', '2026-11-30-trip-detail-white-screen');
const API = 'http://127.0.0.1:5399/api';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TRIP = {
  id: '101',
  familyId: '10',
  title: '威海看海',
  status: 'PLANNED',
  startDate: '2026-12-01',
  endDate: '2026-12-05',
  timezone: 'Asia/Shanghai',
  destinationsJson: [{ name: '威海' }],
  version: 3,
  memberCount: 2,
  budgetMinor: '500000',
};
const MEMBERS = [
  {
    id: '1',
    tripId: '101',
    userId: '1',
    role: 'LEADER',
    isExternal: false,
    accessLevel: 'ACTIVE',
    displayName: 'Kira',
    nickname: 'Kira',
    managedBy: null,
    joinedAt: '2026-11-01T00:00:00.000Z',
  },
  {
    id: '2',
    tripId: '101',
    userId: null,
    role: 'MEMBER',
    isExternal: true,
    accessLevel: 'ACTIVE',
    displayName: '妈妈',
    nickname: null,
    managedBy: '1',
    joinedAt: '2026-11-01T00:00:00.000Z',
  },
];
const ITEMS = [
  {
    id: 'i1',
    tripId: '101',
    title: '到达威海',
    startAt: '2026-12-01T09:00:00.000Z',
    endAt: '2026-12-01T11:00:00.000Z',
    location: '威海北站',
    blocksJson: [{ type: 'text', text: '出站后打车去酒店' }],
    sort: 0,
    version: 1,
    lat: 37.51,
    lng: 122.12,
    transport: 'CAR',
  },
  {
    id: 'i2',
    tripId: '101',
    title: '海边散步',
    startAt: '2026-12-02T16:00:00.000Z',
    location: '国际海水浴场',
    sort: 0,
    version: 1,
    lat: 37.47,
    lng: 122.15,
    transport: 'WALK',
  },
  {
    id: 'i3',
    tripId: '101',
    title: '返程',
    startAt: '2026-12-05T15:00:00.000Z',
    endAt: '2026-12-05T19:00:00.000Z',
    sort: 0,
    version: 1,
    transport: 'TRAIN',
  },
];
// 旧版回忆快照：缺 memberNames / expenseSummary（不可变 JSON 的向后兼容场景）
const OLD_SNAPSHOT = {
  schemaVersion: 1,
  type: 'TRIP',
  year: 2026,
  familyId: '10',
  trip: {
    id: '101',
    title: '威海看海',
    status: 'FINISHED',
    startDate: '2026-12-01',
    endDate: '2026-12-05',
    timezone: 'Asia/Shanghai',
    memberCount: 2,
  },
  itinerary: [{ date: '2026-12-01', title: '到达威海' }],
  mediaCount: 0,
  generatedAt: '2026-12-05T12:00:00.000Z',
};

function apiData(p) {
  if (p === '/auth/login')
    return {
      token: 'test-token',
      expiresIn: 3600,
      user: { id: '1', nickname: 'Kira' },
      isNewUser: false,
    };
  if (p === '/auth/me') return { user: { id: '1', nickname: 'Kira' } };
  if (p === '/families') return { items: [{ id: '10', name: '我家', ownerId: '1' }], meta: {} };
  if (p === '/trips/101')
    return { trip: TRIP, members: MEMBERS, myRole: 'LEADER', myAccessLevel: 'ACTIVE' };
  if (p === '/itineraries') return { items: ITEMS, meta: {} };
  if (p === '/media') return { items: [], meta: {} };
  if (p === '/memories')
    return {
      items: [
        {
          id: '1',
          type: 'TRIP',
          year: 2026,
          familyId: '10',
          refId: '101',
          summary: { tripTitle: '威海看海' },
        },
      ],
      meta: {},
    };
  if (p === '/memories/1')
    return { memory: { id: '1', type: 'TRIP', year: 2026 }, snapshot: OLD_SNAPSHOT };
  return { items: [], meta: {} };
}

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let file = path.join(
        DIST,
        req.url === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]),
      );
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
        file = path.join(DIST, 'index.html');
      const ext = path.extname(file);
      const mime =
        {
          '.html': 'text/html; charset=utf-8',
          '.js': 'application/javascript',
          '.css': 'text/css',
          '.png': 'image/png',
        }[ext] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(PORT, () => resolve(server));
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await serve();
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
    const u = new URL(url);
    const p = u.pathname.replace(/^\/api/, '');
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Request-Id',
      'Content-Type': 'application/json',
    };
    if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors, body: '' });
    const body = JSON.stringify({ code: 0, message: 'ok', data: apiData(p) });
    req.respond({ status: 200, headers: cors, body });
  });
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push('console: ' + m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e).slice(0, 200)));

  async function shot(name, hash) {
    consoleErrors.length = 0;
    await page.goto(`http://127.0.0.1:${PORT}/#${hash}`, { waitUntil: 'load', timeout: 30000 });
    await sleep(2500);
    const info = await page.evaluate(() => {
      const body = document.body.innerText || '';
      return {
        len: body.length,
        text: body.replace(/\s+/g, ' ').slice(0, 220),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        taroPages: document.querySelectorAll('.taro_page').length,
      };
    });
    const file = path.join(OUT, `${PREFIX}-${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    console.log(
      `${PREFIX}-${name}: len=${info.len} pages=${info.taroPages} bg=${info.bodyBg} :: ${info.text}`,
    );
    if (consoleErrors.length) console.log('  errors:', consoleErrors.slice(0, 3));
    return info;
  }

  await shot('itinerary', '/pages/TripDetailPage?id=101');
  await shot('memory', '/pages/TripDetailPage?id=101&tab=memory');

  await browser.close();
  server.close();
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
