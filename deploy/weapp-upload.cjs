#!/usr/bin/env node
/**
 * 微信小程序自动上传脚本（基于 miniprogram-ci）
 * ============================================================================
 * 用途：
 *   不依赖打开微信开发者工具 GUI，直接将 apps/client/dist 上传为微信公众平台开发版/体验版。
 *   stdout 最后一行固定输出单行 JSON，与 deploy/agent-deploy.sh 风格保持一致。
 *
 * 首次使用前准备（只需做一次）：
 *   1. 登录微信公众平台（mp.weixin.qq.com）→ 开发管理 → 开发设置 → 小程序代码上传
 *   2. 下载代码上传密钥文件，保存到：deploy/.secrets/private.<appid>.key
 *      （该目录已加入 .gitignore，严禁提交到仓库）
 *   3. 将本机公网 IP 加入同一页面的「IP 白名单」（或关闭 IP 白名单校验）
 *
 * 用法：
 *   node deploy/weapp-upload.cjs --dry-run                   # 校验配置、构建产物与密钥，不真正上传
 *   node deploy/weapp-upload.cjs --build                     # 先构建 weapp 再上传
 *   node deploy/weapp-upload.cjs --version 0.1.2 --desc "修复清单问题"
 *   node deploy/weapp-upload.cjs --robot 2                   # 指定 CI 机器人编号（1-30，默认 1）
 *
 * 环境变量：
 *   WEAPP_UPLOAD_KEY_PATH  自定义上传私钥文件路径
 *   WEAPP_ROBOT            CI 机器人编号（默认 1）
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const PROJECT_CONFIG_PATH = path.join(REPO_ROOT, 'project.config.json');
const ROOT_PKG_PATH = path.join(REPO_ROOT, 'package.json');

function parseArgs(argv) {
  const opts = {
    build: false,
    dryRun: false,
    version: '',
    desc: '',
    keyPath: process.env.WEAPP_UPLOAD_KEY_PATH || '',
    robot: Number(process.env.WEAPP_ROBOT || 1),
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--build') {
      opts.build = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--version' && argv[i + 1]) {
      opts.version = argv[++i];
    } else if (arg === '--desc' && argv[i + 1]) {
      opts.desc = argv[++i];
    } else if (arg === '--key' && argv[i + 1]) {
      opts.keyPath = argv[++i];
    } else if (arg === '--robot' && argv[i + 1]) {
      opts.robot = Number(argv[++i]);
    }
  }
  return opts;
}

function emitSummary(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function getGitInfo() {
  try {
    const sha = execSync('git rev-parse --short HEAD', { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    const subject = execSync('git log -1 --pretty=%s', { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    return { sha, subject };
  } catch {
    return { sha: 'local', subject: 'Agent 自动上传' };
  }
}

async function main() {
  const opts = parseArgs(process.argv);
  const startTs = Date.now();

  if (!fs.existsSync(PROJECT_CONFIG_PATH)) {
    emitSummary({ ok: false, code: 'PROJECT_CONFIG_MISSING', message: '找不到 project.config.json' });
    process.exit(1);
  }

  const projectConfig = JSON.parse(fs.readFileSync(PROJECT_CONFIG_PATH, 'utf8'));
  const rootPkg = JSON.parse(fs.readFileSync(ROOT_PKG_PATH, 'utf8'));
  const appid = projectConfig.appid;
  const miniprogramRoot = path.resolve(REPO_ROOT, projectConfig.miniprogramRoot || 'apps/client/dist');

  if (!appid) {
    emitSummary({ ok: false, code: 'APPID_MISSING', message: 'project.config.json 缺少 appid' });
    process.exit(1);
  }

  let ci;
  try {
    ci = require('miniprogram-ci');
  } catch (err) {
    emitSummary({
      ok: false,
      code: 'CI_DEPENDENCY_MISSING',
      message: `缺少 miniprogram-ci 依赖：${err.message}`,
    });
    process.exit(1);
  }

  if (opts.build) {
    console.error('[weapp-upload] 正在构建微信小程序产物...');
    execSync('pnpm --filter @family-trip/client run build:weapp', {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  }

  const appJsonPath = path.join(miniprogramRoot, 'app.json');
  if (!fs.existsSync(appJsonPath)) {
    emitSummary({
      ok: false,
      code: 'DIST_MISSING',
      message: `未找到构建产物 ${appJsonPath}，请先执行 pnpm run build:client 或加 --build`,
    });
    process.exit(1);
  }

  const defaultKeyPath = path.join(REPO_ROOT, 'deploy', '.secrets', `private.${appid}.key`);
  const keyPath = opts.keyPath ? path.resolve(opts.keyPath) : defaultKeyPath;
  const keyExists = fs.existsSync(keyPath);

  const git = getGitInfo();
  const baseVersion = rootPkg.version || '0.1.0';
  const version = opts.version || `${baseVersion}-${git.sha}`;
  const desc = opts.desc || `${git.subject} (${git.sha})`;

  if (opts.dryRun) {
    emitSummary({
      ok: keyExists,
      code: keyExists ? 'DRY_RUN_READY' : 'KEY_MISSING',
      appid,
      version,
      desc,
      robot: opts.robot,
      projectPath: path.relative(REPO_ROOT, miniprogramRoot),
      keyPath: path.relative(REPO_ROOT, keyPath),
      keyExists,
      message: keyExists
        ? '上传自检通过（dry-run），可直接执行真实上传'
        : `缺少上传私钥文件：请从微信公众平台下载并放到 ${path.relative(REPO_ROOT, defaultKeyPath)}`,
    });
    process.exit(keyExists ? 0 : 2);
  }

  if (!keyExists) {
    emitSummary({
      ok: false,
      code: 'KEY_MISSING',
      appid,
      expectedKeyPath: path.relative(REPO_ROOT, defaultKeyPath),
      message: `未找到小程序代码上传密钥，请从微信公众平台下载并放到 ${path.relative(REPO_ROOT, defaultKeyPath)}（或通过 WEAPP_UPLOAD_KEY_PATH 指定）`,
    });
    process.exit(1);
  }

  try {
    console.error(`[weapp-upload] 正在上传小程序 ${appid} v${version}（robot=${opts.robot}）...`);
    const project = new ci.Project({
      appid,
      type: 'miniProgram',
      projectPath: miniprogramRoot,
      privateKeyPath: keyPath,
      ignores: ['node_modules/**/*'],
    });

    const uploadResult = await ci.upload({
      project,
      version,
      desc,
      robot: opts.robot,
      setting: {
        es6: Boolean(projectConfig.setting && projectConfig.setting.es6),
        es7: Boolean(projectConfig.setting && projectConfig.setting.enhance),
        minify: Boolean(projectConfig.setting && projectConfig.setting.minified),
        minifyWXML: Boolean(projectConfig.setting && projectConfig.setting.minifyWXML),
        minifyWXSS: Boolean(projectConfig.setting && projectConfig.setting.minifyWXSS),
      },
      onProgressUpdate: (info) => {
        if (info && info._msg) {
          console.error(`[weapp-upload] ${info._msg}`);
        }
      },
    });

    emitSummary({
      ok: true,
      code: 'UPLOAD_OK',
      appid,
      version,
      desc,
      robot: opts.robot,
      durationSec: Math.round((Date.now() - startTs) / 1000),
      subPackageInfo: uploadResult && uploadResult.subPackageInfo ? uploadResult.subPackageInfo : [],
      message: `上传成功：${appid} v${version}`,
    });
  } catch (err) {
    emitSummary({
      ok: false,
      code: 'UPLOAD_FAILED',
      appid,
      version,
      message: err && err.message ? err.message : String(err),
    });
    process.exit(1);
  }
}

main();
