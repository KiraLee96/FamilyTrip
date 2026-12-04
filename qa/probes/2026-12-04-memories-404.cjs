/**
 * 年度回忆 404（feedback-cluster: memories-annual-404，P1）—— 前后对比取证
 * ============================================================================
 * 复现场景（不依赖真实后端 / 生产数据）：
 *   客户端把「我的第一个家庭」缓存在模块内存里。家庭在别处被解散后，这份
 *   缓存仍指向已解散的 familyId（线上实测：403397607944097792 于 2026-12-03
 *   11:20 被软删），于是 `GET /memories?familyId=<已解散>` 回 4040。
 *
 * 两个场景：
 *   A. 缓存过期，但账号仍在另一个家庭里 → 期望自动重试一次成功。
 *      基线（b65a0aa）：404 被当成空数据 → 显示「2026 年的回忆还没生成」（假空态）。
 *      本分支（3ef1772）：丢掉缓存、重新解析家庭、重试一次 → 展示年度回忆卡。
 *   B. 重试后仍 4040（例如新家庭也没有权限）→ 期望把失败如实显示出来。
 *      基线：仍是假空态，用户点「生成」再吃一次同样的错。
 *      本分支：就地显示「资源不存在（code 4040）」+ 重试。
 *
 * 用法（依赖仓库外的 puppeteer / chrome）：
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-memories-404.cjs \
 *     <distDir> <port> <prefix>
 * 例：
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-memories-404.cjs \
 *     /tmp/ftqa/dist-mem-before 5440 before
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-memories-404.cjs \
 *     /tmp/ftqa/dist-mem-after 5441 after
 */
const puppeteer = require('puppeteer');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = process.argv[2];
const PORT = Number(process.argv[3] || 5440);
const PREFIX = process.argv[4] || 'before';
const OUT = path.join(__dirname, '..', 'reports', '2026-12-04-memories-404');
const API = 'http://127.0.0.1:5399/api';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 合成 id：复刻「缓存里是已解散家庭、账号仍在另一个家庭」的形态。
// 线上真机那一组 id 已在 issue #16 里出现过，此处不重复落库（仓库是公开的）。
const STALE_FAMILY = '100';
const ALIVE_FAMILY = '200';

const ANNUAL_SNAPSHOT = {
  schemaVersion: 1,
  type: 'ANNUAL',
  year: 2026,
  familyId: ALIVE_FAMILY,
  expenseSummary: {
    currency: 'CNY',
    totalMinor: '1234500',
    pendingRateCount: 0,
    byCategory: { 住宿: '800000', 交通: '434500' },
  },
  mediaCount: 42,
  generatedAt: '2026-12-03T12:00:00.000Z',
};

const ANNUAL_ITEM = {
  id: 'm1',
  familyId: ALIVE_FAMILY,
  year: 2026,
  type: 'ANNUAL',
  refId: null,
  createdAt: '2026-12-03T12:00:00.000Z',
  summary: {
    tripTitle: null,
    memberCount: null,
    itineraryCount: 0,
    totalMinor: '1234500',
    pendingRateCount: 0,
    mediaCount: 42,
  },
};

const TRIP = {
  id: '101',
  familyId: ALIVE_FAMILY,
  title: '威海看海',
  status: 'FINISHED',
  startDate: '2026-08-01',
  endDate: '2026-08-05',
  timezone: 'Asia/Shanghai',
  destinationsJson: [{ name: '威海' }],
  version: 2,
  memberCount: 1,
  budgetMinor: '0',
};

// 模拟后端状态：初始只有「过期的家庭 id」；一旦它换来的 /memories 404，
// 说明客户端已走到「缓存失效」这一步，此后 /families 才返回真正有效的家庭。
let familiesState = 'stale';
let scenario = 'recover';
let calls = [];

function envelope(data) {
  return JSON.stringify({ code: 0, message: 'ok', data });
}
function notFound() {
  return JSON.stringify({ code: 4040, message: '资源不存在', data: null, meta: {} });
}

function familiesBody() {
  const id = familiesState === 'stale' ? STALE_FAMILY : ALIVE_FAMILY;
  return { items: [{ id, name: '我的家庭', ownerUserId: '1', memberCount: 1 }], meta: {} };
}

function apiBody(method, p, query) {
  if (p === '/auth/login') {
    return {
      token: 'test-token',
      expiresIn: 3600,
      user: { id: '1', nickname: '小珂' },
      isNewUser: false,
    };
  }
  if (p === '/auth/me') return { user: { id: '1', nickname: '小珂' } };
  if (p === '/families' && method === 'GET') return familiesBody();
  if (p === '/trips' && method === 'GET') return { items: [TRIP], meta: {} };
  if (p === '/wishes' && method === 'GET') return { items: [], meta: {} };

  if (p === '/memories' && method === 'GET') {
    const familyId = query.get('familyId');
    if (familyId === STALE_FAMILY) {
      // 过期家庭：服务端按「不存在」回 4040（与线上一致）；客户端据此自愈。
      familiesState = 'alive';
      return { __status: 404, __body: notFound() };
    }
    if (familyId === ALIVE_FAMILY) {
      if (scenario === 'persistent') {
        return { __status: 404, __body: notFound() };
      }
      return { items: [ANNUAL_ITEM], meta: { total: 1 } };
    }
    return { items: [], meta: { total: 0 } };
  }

  if (p === '/memories/m1' && method === 'GET') {
    return {
      memory: ANNUAL_ITEM,
      snapshot: ANNUAL_SNAPSHOT,
    };
  }

  return { items: [], meta: {} };
}

function serveStatic(dir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const clean = decodeURIComponent(req.url.split('?')[0]);
      let file = path.join(dir, clean === '/' ? 'index.html' : clean);
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
        file = path.join(dir, 'index.html');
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

function pageText(page) {
  return page.evaluate(() => {
    const vis = [...document.querySelectorAll('.taro_page_show')].pop();
    return ((vis || document.body).innerText || '').replace(/\s+/g, ' ').trim();
  });
}

/** 把「年度回忆」区块滚到视口中间，保证截图只取这一段。 */
function scrollToAnnual(page) {
  return page.evaluate(() => {
    const nodes = [...document.querySelectorAll('taro-view-core, taro-text-core')];
    const hit = nodes
      .filter((e) => (e.innerText || '').includes('年度回忆'))
      .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length)[0];
    if (hit) hit.scrollIntoView({ block: 'center' });
    return hit !== undefined;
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
    const u = new URL(url);
    const p = u.pathname.replace(/^\/api/, '');
    let body = {};
    try {
      body = req.postData() ? JSON.parse(req.postData()) : {};
    } catch {
      body = {};
    }
    if (req.method() !== 'OPTIONS' && !p.startsWith('/auth/')) {
      calls.push(`${req.method()} ${p}${u.search}`);
    }
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Request-Id',
      'Content-Type': 'application/json',
    };
    if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors, body: '' });
    const out = apiBody(req.method(), p, u.searchParams, body);
    const status = out.__status || 200;
    const payload = out.__body || envelope(out);
    req.respond({ status, headers: cors, body: payload });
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

  async function reload(nextScenario) {
    scenario = nextScenario;
    familiesState = 'stale';
    calls = [];
    // 先离开再进入，确保是整页重载（同 URL 只改 hash 不会重建模块，
    // familyId 的模块级缓存会跨场景残留）。
    await page.goto('about:blank');
    await page.goto(`http://127.0.0.1:${PORT}/#/pages/PlanPage`, {
      waitUntil: 'load',
      timeout: 30000,
    });
    await sleep(2600);
    const found = await scrollToAnnual(page);
    await sleep(500);
    return found;
  }

  // ── 场景 A：缓存过期，但还有有效家庭 → 自动重试一次成功 ─────────
  const foundA = await reload('recover');
  const recoveredText = await pageText(page);
  const recoveredShot = await shot('stale-recovered');
  result.scenarios.recovered = {
    annualSectionFound: foundA,
    text: recoveredText.slice(0, 500),
    calls: [...calls],
    screenshot: path.basename(recoveredShot),
  };

  // ── 场景 B：重试后仍 4040 → 必须如实报错，而不是假空态 ──────────
  const foundB = await reload('persistent');
  const persistentText = await pageText(page);
  const persistentShot = await shot('persistent-404');
  result.scenarios.persistent = {
    annualSectionFound: foundB,
    text: persistentText.slice(0, 500),
    calls: [...calls],
    screenshot: path.basename(persistentShot),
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
