/**
 * 客户端工程与跨端不变量守卫（替代原 STYLE_ADAPTATION.md / HANDOFF.md / 本地联调避坑清单中的可机械检查项）
 * ============================================================================
 * 1. 禁止在源码 CSS 中手写 rpx（由 Taro pxtransform 基于 designWidth=375 自动换算）。
 * 2. theme.css 双端变量块（#ifndef h5 的 page 与 #ifdef h5 的 :root）变量名集合完全一致。
 * 3. config/index.ts 保持 designWidth=375 与 h5 selectorBlackList=['page']。
 * 4. app.config.ts 的 tabBar 数量不超过微信硬上限 5。
 * 5. src/utils/*.ts 纯函数不导入 @tarojs/components（防止 vitest 节点环境报错）。
 * 6. 仓库根目录 *.cmd 脚本保持纯 ASCII + CRLF 换行（防止 Windows cmd GBK/LF 解析故障）。
 */

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLIENT_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));

function collectFiles(dir: string, ext: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('dist-')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      collectFiles(full, ext, acc);
    } else if (name.endsWith(ext)) {
      acc.push(full);
    }
  }
  return acc;
}

function extractCssVarNames(block: string): string[] {
  return [...block.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]!).sort();
}

describe('客户端跨端样式与工程不变量', () => {
  it('禁止在客户端 CSS 中手写 rpx（由 pxtransform 自动转换）', () => {
    const cssFiles = collectFiles(join(CLIENT_ROOT, 'src'), '.css');
    expect(cssFiles.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of cssFiles) {
      const content = readFileSync(file, 'utf8');
      const lines = content.split('\n');
      lines.forEach((line, idx) => {
        // 跳过纯注释行
        if (/^\s*(\/\*|\*|\/\/)/.test(line)) return;
        if (/\d+rpx\b/i.test(line)) {
          violations.push(`${file}:${idx + 1} -> ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it('theme.css 中小程序 page 与 H5 :root 的设计变量集合保持严格同步', () => {
    const css = readFileSync(join(CLIENT_ROOT, 'src/styles/theme.css'), 'utf8');
    const weappMatch =
      /\/\*\s*#ifndef h5\s*\*\/[\s\S]*?page\s*\{([\s\S]*?)\}[\s\S]*?\/\*\s*#endif\s*\*\//.exec(css);
    const h5Match =
      /\/\*\s*#ifdef h5\s*\*\/[\s\S]*?:root\s*\{([\s\S]*?)\}[\s\S]*?\/\*\s*#endif\s*\*\//.exec(css);
    expect(weappMatch, '缺少 #ifndef h5 的 page 变量块').not.toBeNull();
    expect(h5Match, '缺少 #ifdef h5 的 :root 变量块').not.toBeNull();

    const weappVars = extractCssVarNames(weappMatch![1]!);
    const h5Vars = extractCssVarNames(h5Match![1]!);
    expect(weappVars.length).toBeGreaterThan(15);
    expect(weappVars).toEqual(h5Vars);
  });

  it('Taro 编译配置锁定 designWidth=375 且 H5 pxtransform 排除 page 选择器', () => {
    const cfg = readFileSync(join(CLIENT_ROOT, 'config/index.ts'), 'utf8');
    expect(cfg).toMatch(/designWidth:\s*375\b/);
    expect(cfg).toMatch(/selectorBlackList:\s*\[\s*['"]page['"]\s*\]/);
  });

  it('tabBar 标签数量不超过微信硬上限 5', () => {
    const appCfg = readFileSync(join(CLIENT_ROOT, 'src/app.config.ts'), 'utf8');
    const tabListMatch = /tabBar:\s*\{[\s\S]*?list:\s*\[([\s\S]*?)\]/m.exec(appCfg);
    expect(tabListMatch, '未找到 tabBar.list 配置').not.toBeNull();
    const pagePaths = [...tabListMatch![1]!.matchAll(/pagePath\s*:/g)];
    expect(pagePaths.length).toBeGreaterThanOrEqual(2);
    expect(pagePaths.length).toBeLessThanOrEqual(5);
  });

  it('src/utils 纯逻辑模块不直接导入 @tarojs/components（保证 Vitest 可测）', () => {
    const utilFiles = collectFiles(join(CLIENT_ROOT, 'src/utils'), '.ts').filter(
      (f) => !f.endsWith('.test.ts'),
    );
    expect(utilFiles.length).toBeGreaterThan(5);

    const violations: string[] = [];
    for (const file of utilFiles) {
      const content = readFileSync(file, 'utf8');
      if (/from\s+['"]@tarojs\/components['"]/.test(content)) {
        violations.push(file);
      }
    }
    expect(violations).toEqual([]);
  });

  it('禁止在客户端源码中对 BigInt 使用 ** 幂运算（Babel 会降级为不支持 BigInt 的 Math.pow）', () => {
    const srcFiles = [
      ...collectFiles(join(CLIENT_ROOT, 'src'), '.ts'),
      ...collectFiles(join(CLIENT_ROOT, 'src'), '.tsx'),
    ].filter((f) => !f.includes('__tests__') && !f.endsWith('.test.ts'));
    expect(srcFiles.length).toBeGreaterThan(10);

    const violations: string[] = [];
    for (const file of srcFiles) {
      const content = readFileSync(file, 'utf8');
      const lines = content.split('\n');
      lines.forEach((line, idx) => {
        if (/^\s*(\/\*|\*|\/\/)/.test(line)) return;
        if (/\b\d+n\s*\*\*|\*\*\s*BigInt\b|\bBigInt\([^)]*\)\s*\*\*/.test(line)) {
          violations.push(`${file}:${idx + 1} -> ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it('仓库根目录 .cmd 脚本仅含 ASCII 字节且使用 CRLF 换行', () => {
    const cmdFiles = readdirSync(REPO_ROOT)
      .filter((name) => name.toLowerCase().endsWith('.cmd'))
      .map((name) => join(REPO_ROOT, name));
    expect(cmdFiles.length).toBeGreaterThan(0);

    for (const file of cmdFiles) {
      const buf = readFileSync(file);
      for (let i = 0; i < buf.length; i++) {
        expect(buf[i], `${file} 字节偏移 ${i} 含非 ASCII 字符`).toBeLessThanOrEqual(127);
      }
      const text = buf.toString('ascii');
      const bareLf = text.replace(/\r\n/g, '').includes('\n');
      expect(bareLf, `${file} 包含裸 LF 换行，Windows cmd 要求 CRLF`).toBe(false);
    }
  });
});
