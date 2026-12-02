/**
 * 安排所属天数应按日期计算 —— 前后对比取证（反馈 #12，P2）
 * ============================================================================
 * 复现场景（不依赖真实后端 / 生产数据）：
 *   行程 12/01 出发，先添加 12/04 的安排，再添加 12/02 的安排。
 *   修复前：天数按「第几个有安排的日子」编号 → 12/02 = 第1天、12/04 = 第2天。
 *   修复后：天数按「安排日期 - 行程起始日」计算 → 12/02 = 第2天、12/04 = 第4天。
 *
 * 另跑一组起始日期改成 11/30 的场景，验证起始日变化后天数同步更新
 * （12/02 = 第3天、12/04 = 第5天）。
 *
 * 用法（依赖仓库外的 puppeteer）：
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-schedule-day-by-date.cjs \
 *     <distDir> <port> <prefix> [startDate]
 * 例：
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-schedule-day-by-date.cjs \
 *     /tmp/ftqa/dist-day-before 5317 before 2026-12-01
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-schedule-day-by-date.cjs \
 *     /tmp/ftqa/dist-day-after  5318 after  2026-12-01
 */
const puppeteer = require('puppeteer');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = process.argv[2];
const PORT = Number(process.argv[3] || 5317);
const PREFIX = process.argv[4] || 'before';
const START = process.argv[5] || '2026-12-01';
const OUT = path.join(__dirname, '..', 'reports', '2026-12-02-schedule-day-by-date');
const API = 'http://127.0.0.1:5399/api';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TRIP = {
  id: '101',
  familyId: '10',
  title: '威海看海',
  status: 'PLANNED',
  startDate: START,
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
];
// 添加顺序：先 12/04，再 12/02（对应反馈里的「乱序添加」）。
const ITEMS = [
  {
    id: 'i1',
    tripId: '101',
    title: '古镇夜游',
    startAt: '2026-12-04T19:00:00.000Z',
    location: '古城老街',
    sort: 0,
    version: 1,
  },
  {
    id: 'i2',
    tripId: '101',
    title: '海边栈道',
    startAt: '2026-12-02T09:00:00.000Z',
    location: '环海路',
    sort: 0,
    version: 1,
  },
];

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
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)));

  await page.goto(`http://127.0.0.1:${PORT}/#/pages/TripDetailPage?id=101`, {
    waitUntil: 'load',
    timeout: 30000,
  });
  await sleep(2500);
  const info = await page.evaluate(() => ({
    dayNos: [...document.querySelectorAll('.day__no')].map((e) => e.textContent?.trim() ?? ''),
    dayDates: [...document.querySelectorAll('.day__date')].map((e) =>
      (e.textContent ?? '').replace(/\s+/g, ' ').trim(),
    ),
    pageText: (document.body.innerText ?? '').replace(/\s+/g, ' ').slice(0, 260),
  }));
  const name = `${PREFIX}-start-${START}.png`;
  await page.screenshot({ path: path.join(OUT, name), fullPage: true });
  fs.writeFileSync(
    path.join(OUT, `${PREFIX}-start-${START}.json`),
    JSON.stringify({ prefix: PREFIX, startDate: START, ...info, errors }, null, 2),
  );
  console.log(
    `${PREFIX} start=${START} :: ${info.dayDates.map((d, i) => `${info.dayNos[i]} ${d}`).join(' | ')}`,
  );
  if (errors.length) console.log('  errors:', errors.slice(0, 3));

  await browser.close();
  server.close();
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
