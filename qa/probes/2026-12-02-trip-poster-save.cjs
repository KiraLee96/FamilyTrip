/**
 * 行程长图「保存 / 转发」可达性取证（2026-12-02，P2 反馈第 13 号）
 * ============================================================================
 * 反馈：行程详情页生成分享长图后，「保存 / 分享」点了没反应或失败。
 * 本脚本用 H5 构建跑同一个 `TripPosterSheet` 组件，按真实触摸坐标判定：
 *   1. 长图生成后，底部「重新生成 / 分享 / 保存」是否落在视口内、且在弹层可视区内；
 *   2. 按钮中心点做 hit-test（elementFromPoint）是否命中按钮本身（而不是被
 *      弹层 overflow:hidden 裁掉、或点到遮罩）；
 *   3. 点「保存」是否真的走到下载（H5 下载锚点）；
 *   4. 点「分享」（浏览器不支持系统分享面板时）是否给出明确提示，而不是无响应。
 *
 * 修复前（基线）：弹层内容不滚动、画布预览高度不受限，长图会把底部操作按钮
 * 顶出 92vh 的弹层，用户按不到 → 「点了没反应」。
 * 修复后：按钮常驻弹层可视区，保存直达下载，失败/不支持时都有中文提示。
 *
 * 运行前提：apps/client/dist-h5 已构建（API_BASE_URL 指向本脚本的 mock 端口）。
 * 用法（依赖仓库外的 puppeteer）：
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-trip-poster-save.cjs \
 *     <distDir> <port> <prefix>
 * 例：
 *   NODE_PATH=/tmp/ftqa/node_modules node qa/probes/2026-12-02-trip-poster-save.cjs \
 *     /tmp/ftqa/dist-poster-before 5317 before
 * 产物：qa/reports/2026-12-02-trip-poster-save/<prefix>-*.png + <prefix>.json
 */
const puppeteer = require('puppeteer');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = process.argv[2] || path.join(__dirname, '..', '..', 'apps', 'client', 'dist-h5');
const PORT = Number(process.argv[3] || 5317);
const PREFIX = process.argv[4] || 'before';
const OUT = path.join(__dirname, '..', 'reports', '2026-12-02-trip-poster-save');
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
/** 3 天 × 3 条 —— 长图高约 1500 逻辑像素，足以把底部按钮顶出弹层 */
const ITEMS = [];
for (let d = 1; d <= 3; d += 1) {
  const date = `2026-12-0${d}`;
  const rows = [
    ['08:30', '09:30', '酒店早餐'],
    ['10:00', '12:00', '海边栈道散步 · 喂海鸥'],
    ['15:30', '18:00', '国际海水浴场看日落'],
  ];
  rows.forEach(([start, end, title], i) => {
    ITEMS.push({
      id: `i${d}${i}`,
      tripId: '101',
      title,
      startAt: `${date}T${start}:00.000+08:00`,
      endAt: `${date}T${end}:00.000+08:00`,
      location: i === 2 ? '国际海水浴场' : '环海路',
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

/** 读当前弹层里三个操作按钮的几何位置 + hit-test + 提示文案 */
function inspectOps() {
  const sheet = document.querySelector('.sheet--tall');
  const sheetRect = sheet ? sheet.getBoundingClientRect() : null;
  const buttons = [...document.querySelectorAll('.poster-op')].map((el) => {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    return {
      text: (el.innerText || '').replace(/\s+/g, ' ').trim(),
      cx: Math.round(cx),
      cy: Math.round(cy),
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      width: Math.round(r.width),
      height: Math.round(r.height),
      inViewport: r.top >= 0 && r.bottom <= window.innerHeight && r.width > 0,
      inSheet:
        sheetRect !== null &&
        r.top >= sheetRect.top - 0.5 &&
        r.bottom <= sheetRect.bottom + 0.5 &&
        r.width > 0,
      hitTest: hit !== null && (el === hit || el.contains(hit)),
    };
  });
  const bodyText = (document.body.innerText || '').replace(/\s+/g, ' ');
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    sheet: sheetRect && {
      top: Math.round(sheetRect.top),
      bottom: Math.round(sheetRect.bottom),
      height: Math.round(sheetRect.height),
      overflow: getComputedStyle(sheet).overflow,
      scrollHeight: sheet.scrollHeight,
      clientHeight: sheet.clientHeight,
    },
    buttons,
    generated: bodyText.includes('长图已生成'),
    error: (document.querySelector('.poster-err')?.innerText || '').trim(),
    bodyText: bodyText.slice(0, 300),
  };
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

  const report = { prefix: PREFIX, dist: DIST, consoleErrors };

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
  // 等自动生成完成（H5 是同步绘制 + toDataURL，很快就绪）
  await page.waitForFunction(() => (document.body.innerText || '').includes('长图已生成'), {
    timeout: 15000,
  });
  await sleep(400);

  report.opened = await page.evaluate(inspectOps);
  await page.screenshot({ path: path.join(OUT, `${PREFIX}-poster-sheet.png`), fullPage: false });

  // 记录下载锚点点击（不真的落盘），验证「保存」走到了下载这一步
  await page.evaluate(() => {
    window.__downloads = [];
    HTMLAnchorElement.prototype.click = function () {
      window.__downloads.push({ download: this.download, hrefLen: this.href.length });
    };
  });

  // 真实坐标点击「保存」：命中不了按钮就点不到（修复前按钮在弹层外）
  const saveBtn = report.opened.buttons.find((b) => b.text.includes('保存'));
  let saveTap = { reachable: false, toast: '', downloads: [] };
  if (saveBtn && saveBtn.inViewport && saveBtn.hitTest) {
    await page.mouse.click(saveBtn.cx, saveBtn.cy);
    await sleep(700);
    saveTap = await page.evaluate(() => ({
      reachable: true,
      toast: (document.body.innerText || '').includes('已开始下载') ? '已开始下载' : '',
      downloads: window.__downloads || [],
    }));
    await sleep(1200); // 等「已开始下载」toast 自然消失，避免叠到下一张截图
  }
  report.saveTap = saveTap;

  // 分享：H5 无系统分享面板时应给明确提示
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
  });
  const shareBtn = report.opened.buttons.find((b) => b.text.includes('分享'));
  let shareTap = { reachable: false, text: '', modal: false, downloads: [] };
  if (shareBtn && shareBtn.inViewport && shareBtn.hitTest) {
    await page.mouse.click(shareBtn.cx, shareBtn.cy);
    await sleep(700);
    shareTap = await page.evaluate(() => {
      const body = document.body.innerText || '';
      const modal = document.querySelector('.taro-modal__content');
      return {
        reachable: true,
        // 修复前：一闪而过的 toast；修复后：带「保存图片」出口的弹窗
        text:
          (modal && modal.innerText.trim()) ||
          (body.includes('当前浏览器不支持直接分享')
            ? '当前浏览器不支持直接分享，请先保存图片'
            : ''),
        modal: modal !== null,
      };
    });
    await page.screenshot({
      path: path.join(OUT, `${PREFIX}-share-fallback.png`),
      fullPage: false,
    });
    // 有弹窗就点「保存图片」，验证「转发不可用 → 保存」这条路真的能走通
    const confirm = await page.$('.taro-model__confirm');
    if (confirm !== null) {
      await page.evaluate(() => {
        window.__downloads = [];
      });
      await confirm.click();
      await sleep(700);
      shareTap.downloads = await page.evaluate(() => window.__downloads || []);
    }
  }
  report.shareTap = shareTap;

  fs.writeFileSync(path.join(OUT, `${PREFIX}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));

  await browser.close();
  server.close();
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
