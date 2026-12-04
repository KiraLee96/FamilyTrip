/**
 * 行程长图「预览滑不动」取证（2026-12-04，P2 反馈第 18 号）
 * ============================================================================
 * 反馈：生成长图后，预览区域无法上下滑动，图片超出屏幕的部分看不到。
 * 本脚本用 H5 构建跑同一个 `TripPosterSheet` 组件，伪造一份长行程（3 天 × 4 条），
 * 用真实鼠标滚轮在预览区上滚动，判定：
 *   1. 预览区是否存在可滚动容器；当长图高于可视区时，滚轮能否真的带动画布；
 *   2. 滚到底时，长图底部是否进入可视区（整张图都能看到）；
 *   3. 生成失败时是否有错误提示，以及弹层里是否有可直接点到的重试入口；
 *   4. 重试后能否重新生成成功。
 *
 * 运行前提：apps/client/dist-h5 已构建（API_BASE_URL 指向本脚本的 mock 端口）。
 * 用法（依赖仓库外的 puppeteer）：
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-04-trip-poster-scroll.cjs \
 *     <distDir> <port> <prefix>
 * 产物：qa/reports/2026-12-04-trip-poster-scroll/<prefix>-*.png + <prefix>.json
 */
const puppeteer = require('puppeteer');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = process.argv[2] || path.join(__dirname, '..', '..', 'apps', 'client', 'dist-h5');
const PORT = Number(process.argv[3] || 5317);
const PREFIX = process.argv[4] || 'before';
const OUT = path.join(__dirname, '..', 'reports', '2026-12-04-trip-poster-scroll');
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
  destinations: [{ name: '威海' }, { name: '刘公岛' }],
  version: 3,
  memberCount: 3,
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
  {
    id: '3',
    tripId: '101',
    userId: null,
    role: 'MEMBER',
    isExternal: true,
    accessLevel: 'ACTIVE',
    displayName: '爸爸',
    nickname: null,
    managedBy: '1',
    joinedAt: '2026-11-01T00:00:00.000Z',
  },
];
/** 4 天 × 5 条 —— 长图约 2400 逻辑像素高，远超弹层可视区（复现「滑不动」） */
const ITEMS = [];
for (let d = 1; d <= 4; d += 1) {
  const date = `2026-12-0${d}`;
  const rows = [
    ['07:30', '08:20', '酒店早餐'],
    ['09:00', '11:30', '海边栈道散步 · 喂海鸥'],
    ['12:00', '13:30', '渔港边吃海鲜面'],
    ['15:30', '18:00', '国际海水浴场看日落'],
    ['20:00', '21:00', '回酒店休息'],
  ];
  rows.forEach(([start, end, title], i) => {
    ITEMS.push({
      id: `i${d}${i}`,
      tripId: '101',
      title,
      startAt: `${date}T${start}:00.000+08:00`,
      endAt: `${date}T${end}:00.000+08:00`,
      location: i === 3 ? '国际海水浴场' : '环海路',
      sort: i,
      version: 1,
      transport: i === 1 ? 'WALK' : 'CAR',
    });
  });
}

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
        }[ext] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

/**
 * 预览区几何 + 最近的可滚动祖先。
 * clip = 直接裁切画布的元素（基线是 .poster-sheet__canvas-box，修复后是预览滚动容器）。
 */
function inspectPreview() {
  const box = document.querySelector('.poster-sheet__canvas-box');
  const canvas = box ? box.querySelector('canvas') : null;
  if (!box || !canvas || !(canvas instanceof HTMLCanvasElement)) {
    return { found: false, bodyText: (document.body.innerText || '').slice(0, 200) };
  }
  const canvasRect = canvas.getBoundingClientRect();
  const boxRect = box.getBoundingClientRect();

  /**
   * 向上找弹层内部真正可滚动的祖先（scrollHeight > clientHeight + 1 且 overflow-y 可滚）。
   * 只在 .sheet 之内找：页面本身也能滚，但那不代表长图预览可滑动。
   */
  const sheetEl = document.querySelector('.sheet--tall');
  let scroller = null;
  let node = canvas.parentElement;
  while (node && node !== sheetEl && node !== document.body) {
    const cs = getComputedStyle(node);
    const oy = cs.overflowY;
    if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
      scroller = node;
      break;
    }
    node = node.parentElement;
  }
  const clipRect = (scroller || box).getBoundingClientRect();

  const top = Math.max(canvasRect.top, clipRect.top, 0);
  const bottom = Math.min(canvasRect.bottom, clipRect.bottom, window.innerHeight);
  return {
    found: true,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    box: {
      top: Math.round(boxRect.top),
      bottom: Math.round(boxRect.bottom),
      height: Math.round(boxRect.height),
      clientHeight: box.clientHeight,
      scrollHeight: box.scrollHeight,
      overflowY: getComputedStyle(box).overflowY,
    },
    canvas: {
      top: Math.round(canvasRect.top),
      bottom: Math.round(canvasRect.bottom),
      height: Math.round(canvasRect.height),
      width: Math.round(canvasRect.width),
    },
    clip: {
      fromScroller: scroller !== null,
      top: Math.round(clipRect.top),
      bottom: Math.round(clipRect.bottom),
      height: Math.round(clipRect.height),
      scrollTop: scroller ? Math.round(scroller.scrollTop) : 0,
      clientHeight: scroller ? scroller.clientHeight : box.clientHeight,
      scrollHeight: scroller ? scroller.scrollHeight : box.scrollHeight,
    },
    visibleHeight: Math.max(0, Math.round(bottom - top)),
    /** 当前视口里长图占整张图的比例（用于对比「滚到底前后」） */
    visibleFraction:
      Math.round(
        (Math.max(
          0,
          Math.min(canvasRect.bottom, clipRect.bottom) - Math.max(canvasRect.top, clipRect.top),
        ) /
          canvasRect.height) *
          1000,
      ) / 1000,
    /** 长图底部是否已滚进可视区（整张图都能看到） */
    bottomVisible: canvasRect.bottom <= clipRect.bottom + 2,
    /** 长图顶部是否在可视区内 */
    topVisible: canvasRect.top >= clipRect.top - 2,
    error: (document.querySelector('.poster-err')?.innerText || '').replace(/\s+/g, ' ').trim(),
    generated: (document.body.innerText || '').includes('长图已生成'),
  };
}

/** 在预览区中心滚一次鼠标滚轮，返回画布位置变化 */
async function wheelOnce(page, deltaY) {
  // 落点必须在「弹层内的滚动视口」里：长图很高时画布中心可能在视口/滚动区之外
  const box = await page.evaluate(() => {
    const el = document.querySelector('.poster-sheet__canvas-box');
    const sheetEl = document.querySelector('.sheet--tall');
    if (!el) return null;
    const findScroller = () => {
      let n = el.parentElement;
      while (n && n !== sheetEl && n !== document.body) {
        const oy = getComputedStyle(n).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n;
        n = n.parentElement;
      }
      return null;
    };
    const target = findScroller() || el;
    const r = target.getBoundingClientRect();
    const boxRect = el.getBoundingClientRect();
    const top = Math.max(r.top, boxRect.top, 0);
    const bottom = Math.min(r.bottom, boxRect.bottom, window.innerHeight);
    return {
      x: r.left + r.width / 2,
      y: top + Math.max(10, (bottom - top) / 2),
    };
  });
  if (box === null) return null;
  const read = () =>
    page.evaluate(() => {
      const c = document.querySelector('.poster-sheet__canvas-box canvas');
      const sheetEl = document.querySelector('.sheet--tall');
      const findScroller = () => {
        let n = c ? c.parentElement : null;
        while (n && n !== sheetEl && n !== document.body) {
          const oy = getComputedStyle(n).overflowY;
          if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n;
          n = n.parentElement;
        }
        return null;
      };
      const s = findScroller();
      return {
        canvasTop: c ? Math.round(c.getBoundingClientRect().top) : null,
        scrollTop: s ? Math.round(s.scrollTop) : 0,
      };
    });
  const before = await read();
  await page.mouse.move(box.x, box.y);
  await page.mouse.wheel({ deltaY });
  await sleep(450);
  const after = await read();
  return {
    canvasMoved:
      before.canvasTop !== null && after.canvasTop !== null
        ? after.canvasTop - before.canvasTop
        : null,
    scrollTopBefore: before.scrollTop,
    scrollTopAfter: after.scrollTop,
  };
}

async function openPoster(page) {
  await page.goto(`http://127.0.0.1:${PORT}/#/pages/TripDetailPage?id=101`, {
    waitUntil: 'load',
    timeout: 30000,
  });
  await page.waitForFunction(() => (document.body.innerText || '').includes('分享行程长图'), {
    timeout: 20000,
  });
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('.trip__op, .btn')].find((n) =>
      (n.innerText || '').includes('分享行程长图'),
    );
    el.click();
  });
}

/**
 * 让画布停在「完整长图」上。
 * 基线里首次自动生成可能用初始高度 1200 绘制（3 天 × 4 条实际需要 1798），
 * 画布只有 2400 物理像素、图片本身被截断；点一次「重新生成」会按稳定后的高度重画。
 * 修复后首次生成就是完整的 3596，不需要额外点击。
 */
async function ensureCompletePoster(page) {
  const readHeight = () =>
    page.evaluate(() => {
      const c = document.querySelector('.poster-sheet__canvas-box canvas');
      return c ? c.height : 0;
    });
  let pixelHeight = await readHeight();
  let clicks = 0;
  for (let i = 0; i < 3 && pixelHeight > 0 && pixelHeight < 3000; i += 1) {
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('.poster-op')].find((el) =>
        (el.innerText || '').includes('重新生成'),
      );
      if (btn) btn.click();
    });
    clicks += 1;
    await sleep(1500);
    pixelHeight = await readHeight();
  }
  return { pixelHeight, clicks };
}

async function newPage(browser, breakFirstExport) {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  if (breakFirstExport) {
    // 只让第 1 次「宽 1500 的海报画布」导出失败，用来验证错误提示 / 重试入口
    await page.evaluateOnNewDocument(() => {
      const orig = HTMLCanvasElement.prototype.toDataURL;
      let failed = false;
      HTMLCanvasElement.prototype.toDataURL = function (...args) {
        if (!failed && this.width === 1500) {
          failed = true;
          throw new Error('probe: canvas export failed');
        }
        return orig.apply(this, args);
      };
    });
  }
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
  return page;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await serve();
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const report = { prefix: PREFIX, dist: DIST };

  // ---------- 1. 长图预览能否滚动看到底部 ----------
  {
    const page = await newPage(browser, false);
    const consoleErrors = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push('console: ' + m.text().slice(0, 200));
    });
    page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e).slice(0, 200)));

    await openPoster(page);
    await page.waitForFunction(() => (document.body.innerText || '').includes('长图已生成'), {
      timeout: 15000,
    });
    await sleep(400);
    const complete = await ensureCompletePoster(page);
    report.posterPixelHeight = complete.pixelHeight;
    /** >0 说明首次自动生成用了初始 1200 高度（长图被截），基线会出现；修复后应恒为 0 */
    report.posterRegenerated = complete.clicks;

    report.opened = await page.evaluate(inspectPreview);
    await page.screenshot({ path: path.join(OUT, `${PREFIX}-preview-top.png`), fullPage: false });

    // 预览区中心滚一次：能带动画布 = 预览可滑动
    report.firstWheel = await wheelOnce(page, 500);
    report.afterFirstWheel = await page.evaluate(inspectPreview);

    // 连续滚到底，检查长图底部是否可见
    for (let i = 0; i < 8; i += 1) {
      await wheelOnce(page, 900);
    }
    await sleep(300);
    report.afterScrollBottom = await page.evaluate(inspectPreview);
    await page.screenshot({
      path: path.join(OUT, `${PREFIX}-preview-scrolled.png`),
      fullPage: false,
    });

    await page.close();
  }

  // ---------- 2. 生成失败：错误提示 + 重试入口 ----------
  {
    const page = await newPage(browser, true);
    await openPoster(page);
    await page.waitForFunction(() => document.querySelector('.poster-err') !== null, {
      timeout: 15000,
    });
    await sleep(300);
    report.errorState = await page.evaluate(() => {
      const err = document.querySelector('.poster-err');
      const retry = err === null ? null : err.querySelector('.poster-err__retry');
      const sheet = document.querySelector('.sheet--tall');
      const sheetRect = sheet ? sheet.getBoundingClientRect() : null;
      const retryRect = retry ? retry.getBoundingClientRect() : null;
      return {
        text: (err?.innerText || '').replace(/\s+/g, ' ').trim(),
        hasRetryInBox: retry !== null,
        retryHitTest:
          retryRect !== null &&
          retryRect.top >= (sheetRect?.top ?? 0) &&
          retryRect.bottom <= (sheetRect?.bottom ?? window.innerHeight),
        bodyText: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
      };
    });
    await page.screenshot({ path: path.join(OUT, `${PREFIX}-error.png`), fullPage: false });

    // 点错误框里的「重试」；基线没有这个入口则退到弹层底部「重新生成」
    const retryClick = await page.evaluate(() => {
      const err = document.querySelector('.poster-err');
      const inBox = err === null ? null : err.querySelector('.poster-err__retry');
      const target =
        inBox ||
        [...document.querySelectorAll('.poster-op')].find((el) =>
          (el.innerText || '').includes('重新生成'),
        );
      if (!target) return 'none';
      target.click();
      return inBox ? 'inErrorBox' : 'regenerateButton';
    });
    report.retryClick = retryClick;
    let retried = false;
    try {
      await page.waitForFunction(() => (document.body.innerText || '').includes('长图已生成'), {
        timeout: 15000,
      });
      retried = true;
    } catch {
      retried = false;
    }
    report.retrySucceeded = retried;
    await sleep(400);
    await page.screenshot({
      path: path.join(OUT, `${PREFIX}-error-retried.png`),
      fullPage: false,
    });
    await page.close();
  }

  report.summary = {
    posterComplete: report.posterPixelHeight >= 3000,
    /** 首次自动生成即为完整长图（不需要点「重新生成」兜底） */
    firstRenderComplete: report.posterRegenerated === 0,
    /** 预览区自己能滚（画布被滚轮带着动） */
    previewScrollable:
      report.firstWheel !== null &&
      report.firstWheel.canvasMoved !== null &&
      report.firstWheel.canvasMoved < -20,
    /** 滚到底时长图底部可见 = 整张长图都能看到 */
    bottomReachable: report.afterScrollBottom.bottomVisible === true,
    errorShown: (report.errorState?.text || '') !== '',
    retryInErrorBox: report.errorState?.hasRetryInBox === true,
    retrySucceeded: report.retrySucceeded === true,
  };

  fs.writeFileSync(path.join(OUT, `${PREFIX}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));

  await browser.close();
  server.close();
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
