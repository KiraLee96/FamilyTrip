#!/usr/bin/env node
/**
 * 微信小程序自动化冒烟测试脚本（基于 miniprogram-automator）
 * ============================================================================
 * 用途：
 *   1. 在微信开发者工具模拟器中自动拉起当前编译产物（apps/client/dist）
 *   2. 遍历全部 5 个一级 Tab 页，采集页面截图、运行时异常、console.error 与渲染状态
 *   3. 输出结构化报告（qa/reports/weapp-smoke-<ts>/report.json），
 *      stdout 最后一行固定为单行 JSON，供 QA Subagent 与主 Agent 直接解析。
 *
 * 用法：
 *   node qa/weapp/smoke.cjs                   # 使用现有 apps/client/dist 产物测试
 *   node qa/weapp/smoke.cjs --build           # 先构建 weapp 再测试
 *   node qa/weapp/smoke.cjs --port 9420       # 指定开发者工具自动化端口
 *   node qa/weapp/smoke.cjs --dry-run         # 仅检查环境（CLI、构建产物、依赖），不拉起工具
 *
 * 环境变量：
 *   WECHAT_DEVTOOLS_CLI   自定义微信开发者工具 cli.bat 路径
 *   WEAPP_AUTOMATOR_PORT  自动化服务端口（默认 9420）
 */

const fs = require('fs');
const path = require('path');
const { execSync, spawn } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DIST_DIR = path.join(REPO_ROOT, 'apps', 'client', 'dist');
const REPORTS_ROOT = path.join(REPO_ROOT, 'qa', 'reports');

/** 待巡检的一级 Tab 页面（与 apps/client/src/app.config.ts 保持一致） */
const TAB_PAGES = [
  { path: '/pages/HomePage', name: 'home', label: '总览' },
  { path: '/pages/PlanPage', name: 'plan', label: '规划' },
  { path: '/pages/TripsPage', name: 'trips', label: '行程' },
  { path: '/pages/ItemsPage', name: 'items', label: '物品' },
  { path: '/pages/ProfilePage', name: 'profile', label: '我的' },
];

/** 常见微信开发者工具 CLI 安装路径（Windows / macOS） */
const DEFAULT_CLI_PATHS = [
  'D:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat',
  'D:\\Program Files\\Tencent\\微信web开发者工具\\cli.bat',
  'C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat',
  'C:\\Program Files\\Tencent\\微信web开发者工具\\cli.bat',
  '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
];

function parseArgs(argv) {
  const opts = {
    build: false,
    dryRun: false,
    port: Number(process.env.WEAPP_AUTOMATOR_PORT || 9420),
    cliPath: process.env.WECHAT_DEVTOOLS_CLI || '',
    slowThresholdMs: 2500,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--build') {
      opts.build = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg === '--cli' && argv[i + 1]) {
      opts.cliPath = argv[++i];
    } else if (arg === '--slow-ms' && argv[i + 1]) {
      opts.slowThresholdMs = Number(argv[++i]);
    }
  }
  return opts;
}

function resolveCliPath(customPath) {
  if (customPath && fs.existsSync(customPath)) {
    return customPath;
  }
  for (const candidate of DEFAULT_CLI_PATHS) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return '';
}

function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function emitSummary(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 通过微信开发者工具 CLI 拉起自动化端口并用 automator.connect() 连接。
 * 说明：Node 22/24 在 Windows 上禁止无 shell 直接 spawn `.bat`（CVE-2024-27980），
 * 直接调 automator.launch() 会触发 EINVAL 被吞成 cliPath 报错；
 * 改由本函数带 shell 启动 `cli.bat auto` 并读取真实输出，再通过 WebSocket 连接。
 */
async function launchAndConnect(automator, cliPath, projectPath, port) {
  const wsEndpoint = `ws://127.0.0.1:${port}`;

  // 1. 若开发者工具已处于自动化就绪状态，直接复用连接（避免重复触发 auto 导致项目重载断线）
  try {
    const existing = await automator.connect({ wsEndpoint });
    await existing.systemInfo();
    return existing;
  } catch {
    // 端口尚未开启，继续走 CLI 拉起流程
  }

  const isWin = process.platform === 'win32';
  const args = ['auto', '--project', projectPath, '--auto-port', String(port)];

  const child = isWin
    ? spawn(
        'cmd.exe',
        ['/d', '/s', '/c', `""${cliPath}" auto --project "${projectPath}" --auto-port ${port}"`],
        {
          cwd: projectPath,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          windowsVerbatimArguments: true,
        },
      )
    : spawn(cliPath, args, {
        cwd: projectPath,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

  let cliOutput = '';
  let cliExited = false;
  let cliExitCode = null;
  child.stdout.on('data', (chunk) => {
    cliOutput += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    cliOutput += chunk.toString();
  });
  child.on('exit', (code) => {
    cliExited = true;
    cliExitCode = code;
  });

  // 2. 等待 CLI 命令执行完毕（避免在 IDE 重载过程中半路连上又被踢断）
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (
      cliOutput.includes('IDE service port disabled') ||
      cliOutput.includes('工具的服务端口已关闭')
    ) {
      const err = new Error('IDE service port disabled');
      err.code = 'DEVTOOLS_PORT_DISABLED';
      throw err;
    }
    if (cliOutput.includes('需要重新登录') || cliOutput.includes('need re-login')) {
      const err = new Error('微信开发者工具登录态已失效，请先在开发者工具里扫码登录');
      err.code = 'DEVTOOLS_LOGIN_REQUIRED';
      throw err;
    }

    if (!cliExited) {
      await sleep(800);
      continue;
    }
    if (cliExitCode !== 0 && cliOutput.trim()) {
      throw new Error(`微信开发者工具 CLI 启动失败（rc=${cliExitCode}）：${cliOutput.trim().slice(-300)}`);
    }

    try {
      const mp = await automator.connect({ wsEndpoint });
      await mp.systemInfo();
      return mp;
    } catch {
      await sleep(1000);
    }
  }
  throw new Error(`等待微信开发者工具自动化端口 ${port} 超时（60s）${cliOutput ? `：${cliOutput.trim().slice(-240)}` : ''}`);
}

function guessOwner(message) {
  const text = String(message || '').toLowerCase();
  if (
    text.includes('500') ||
    text.includes('502') ||
    text.includes('503') ||
    text.includes('request:fail') ||
    text.includes('/api/') ||
    text.includes('internal server error')
  ) {
    return 'backend';
  }
  return 'frontend';
}

async function main() {
  const opts = parseArgs(process.argv);
  const startTs = Date.now();
  const cliPath = resolveCliPath(opts.cliPath);

  if (!cliPath) {
    emitSummary({
      ok: false,
      code: 'CLI_NOT_FOUND',
      message: '未找到微信开发者工具 CLI，请设置环境变量 WECHAT_DEVTOOLS_CLI 或安装微信开发者工具',
    });
    process.exit(1);
  }

  let automator;
  try {
    automator = require('miniprogram-automator');
  } catch (err) {
    emitSummary({
      ok: false,
      code: 'AUTOMATOR_MISSING',
      message: `缺少 miniprogram-automator 依赖：${err.message}`,
    });
    process.exit(1);
  }

  if (opts.build) {
    console.error('[weapp-smoke] 正在构建微信小程序产物...');
    execSync('pnpm --filter @family-trip/client run build:weapp', {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  }

  const appJsonPath = path.join(DIST_DIR, 'app.json');
  if (!fs.existsSync(appJsonPath)) {
    emitSummary({
      ok: false,
      code: 'DIST_MISSING',
      message: `未找到构建产物 ${appJsonPath}，请先执行 pnpm run build:client 或加 --build 参数`,
    });
    process.exit(1);
  }

  if (opts.dryRun) {
    emitSummary({
      ok: true,
      code: 'DRY_RUN_OK',
      cliPath,
      projectPath: REPO_ROOT,
      distReady: true,
      pagesCount: TAB_PAGES.length,
      message: '环境自检通过（dry-run）',
    });
    return;
  }

  const reportDir = path.join(REPORTS_ROOT, `weapp-smoke-${nowStamp()}`);
  fs.mkdirSync(reportDir, { recursive: true });

  const consoleErrors = [];
  const exceptions = [];
  const issues = [];
  const pageResults = [];
  let miniProgram = null;

  try {
    console.error(`[weapp-smoke] 正在连接微信开发者工具（port=${opts.port}）...`);
    miniProgram = await launchAndConnect(automator, cliPath, REPO_ROOT, opts.port);

    miniProgram.on('console', (msg) => {
      if (msg && msg.type === 'error') {
        consoleErrors.push({
          ts: new Date().toISOString(),
          text: Array.isArray(msg.args)
            ? msg.args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')
            : String(msg.text || ''),
        });
      }
    });

    miniProgram.on('exception', (err) => {
      exceptions.push({
        ts: new Date().toISOString(),
        message: err && err.message ? err.message : String(err),
        stack: err && err.stack ? err.stack : '',
      });
    });

    // 等待首页初始化
    await sleep(1500);

    for (let idx = 0; idx < TAB_PAGES.length; idx += 1) {
      const tab = TAB_PAGES[idx];
      const errStart = consoleErrors.length;
      const excStart = exceptions.length;
      const pageStart = Date.now();
      let page = null;
      let textLen = 0;
      let wxmlLen = 0;
      let screenshotPath = '';
      let navError = '';
      let loadMs = 0;

      try {
        // 使用 wx.reLaunch / wx.switchTab 绕开新版开发者工具（2.02+ / 基础库 3.18+）
        // 中 automator.switchTab 偶发 getPageMetaByWebviewId 为 null 的问题
        if (idx === 0) {
          await miniProgram.callWxMethod('reLaunch', { url: tab.path });
        } else {
          await miniProgram.callWxMethod('switchTab', { url: tab.path });
        }
        await sleep(800);
        const stack = await miniProgram.pageStack();
        page = stack && stack.length > 0 ? stack[stack.length - 1] : null;
        if (!page) {
          throw new Error(`页面栈为空，未成功打开 ${tab.path}`);
        }
        const rootEl = (await page.$('page')) || (await page.$('view'));
        const wxml = rootEl ? await rootEl.wxml() : '';
        wxmlLen = wxml.length;
        const plainText = wxml.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        textLen = plainText.length;
        // 只统计真实切页 + WXML 就绪耗时（不含人为等待与截图耗时）
        loadMs = Math.max(0, Date.now() - pageStart - 800);
      } catch (err) {
        loadMs = Math.max(0, Date.now() - pageStart);
        navError = err && err.message ? err.message : String(err);
      }

      if (!navError) {
        try {
          screenshotPath = path.join(reportDir, `${tab.name}.png`);
          await miniProgram.screenshot({ path: screenshotPath });
        } catch {
          // 开发者工具截屏偶发 >10s 超时，不误报为页面渲染失败
          screenshotPath = '';
        }
      }
      const pageConsoleErrors = consoleErrors.slice(errStart);
      const pageExceptions = exceptions.slice(excStart);

      pageResults.push({
        path: tab.path,
        label: tab.label,
        loadMs,
        wxmlLen,
        textLen,
        screenshot: screenshotPath ? path.relative(REPO_ROOT, screenshotPath) : '',
        navError,
        consoleErrorCount: pageConsoleErrors.length,
        exceptionCount: pageExceptions.length,
      });

      if (navError) {
        issues.push({
          type: 'bug',
          severity: 'high',
          owner: 'frontend',
          page: tab.path,
          summary: `切换到「${tab.label}」页面失败：${navError}`,
          screenshot: screenshotPath ? path.relative(REPO_ROOT, screenshotPath) : '',
        });
      } else if (textLen < 4) {
        issues.push({
          type: 'bug',
          severity: 'high',
          owner: 'frontend',
          page: tab.path,
          summary: `「${tab.label}」页面疑似白屏（可见文本长度=${textLen}，WXML长度=${wxmlLen}）`,
          screenshot: screenshotPath ? path.relative(REPO_ROOT, screenshotPath) : '',
        });
      }

      for (const e of pageExceptions) {
        issues.push({
          type: 'bug',
          severity: 'high',
          owner: guessOwner(e.message),
          page: tab.path,
          summary: `「${tab.label}」运行时未捕获异常：${e.message}`,
          screenshot: screenshotPath ? path.relative(REPO_ROOT, screenshotPath) : '',
        });
      }

      for (const e of pageConsoleErrors) {
        issues.push({
          type: 'bug',
          severity: 'medium',
          owner: guessOwner(e.text),
          page: tab.path,
          summary: `「${tab.label}」控制台报错：${e.text.slice(0, 240)}`,
          screenshot: screenshotPath ? path.relative(REPO_ROOT, screenshotPath) : '',
        });
      }

      if (!navError && loadMs > opts.slowThresholdMs) {
        issues.push({
          type: 'optimization',
          severity: 'low',
          owner: 'frontend',
          page: tab.path,
          summary: `「${tab.label}」页面切换耗时 ${loadMs}ms（超过阈值 ${opts.slowThresholdMs}ms），建议排查渲染或首屏请求`,
          screenshot: screenshotPath ? path.relative(REPO_ROOT, screenshotPath) : '',
        });
      }
    }

    const report = {
      generatedAt: new Date().toISOString(),
      durationMs: Date.now() - startTs,
      passed: issues.filter((i) => i.type === 'bug').length === 0,
      bugCount: issues.filter((i) => i.type === 'bug').length,
      optimizationCount: issues.filter((i) => i.type === 'optimization').length,
      pages: pageResults,
      issues,
    };

    const reportFile = path.join(reportDir, 'report.json');
    fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    emitSummary({
      ok: report.passed,
      code: report.passed ? 'PASS' : 'BUGS_FOUND',
      bugCount: report.bugCount,
      optimizationCount: report.optimizationCount,
      durationMs: report.durationMs,
      reportFile: path.relative(REPO_ROOT, reportFile),
      reportDir: path.relative(REPO_ROOT, reportDir),
    });
    process.exit(report.passed ? 0 : 1);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    const isPortClosed =
      (err && err.code === 'DEVTOOLS_PORT_DISABLED') ||
      msg.includes('服务端口') ||
      msg.includes('service port') ||
      msg.includes('IDE service port disabled');
    const isLoginRequired = err && err.code === 'DEVTOOLS_LOGIN_REQUIRED';
    emitSummary({
      ok: false,
      code: isPortClosed
        ? 'DEVTOOLS_PORT_DISABLED'
        : isLoginRequired
          ? 'DEVTOOLS_LOGIN_REQUIRED'
          : 'AUTOMATOR_ERROR',
      message: isPortClosed
        ? '微信开发者工具未开启服务端口：请在开发者工具中打开「设置 → 安全设置 → 安全 → 服务端口（开启）」后重试'
        : msg,
    });
    process.exit(1);
  } finally {
    if (miniProgram) {
      try {
        miniProgram.disconnect();
      } catch {
        // 忽略断开时的清理错误
      }
    }
  }
}

main();
