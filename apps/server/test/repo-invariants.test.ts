/**
 * 后端与仓库级工程门禁测试
 * ============================================================================
 * 将原分散在 AGENTS.md / docs/OVERVIEW.md / apps/server/src/domains/README.md 中的
 * 可机械化规则固化到自动化测试中：
 *   1. 正式接入 apps/server/src/common/ci/access-gate.ts（权限矩阵 + toBuffer R1 + 禁抓取 R7 + 禁擦除边界 R9）。
 *   2. 锁定 pnpm-workspace.yaml 的核心 allowBuilds 白名单，防止 pnpm 11 install 静默失败。
 *   3. 锁定 .github/workflows/ci.yml 包含全套校验与双端构建门禁。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatGateReport, runAccessGate } from '../src/common/ci/access-gate.js';
import { buildApp, DEFAULT_DEV_SECRET, stubWechat } from '../src/composition-root.js';

const SERVER_ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

describe('后端与仓库级自动化门禁', () => {
  it('access-gate 静态安全与权限门禁全部通过（含矩阵、R1 toBuffer、R7 禁抓汇率、R9 禁擦除边界）', () => {
    const report = runAccessGate(join(SERVER_ROOT, 'src'));
    expect(report.checkedFiles).toBeGreaterThan(50);
    expect(report.ok, formatGateReport(report)).toBe(true);
  });

  it('pnpm-workspace.yaml 保留核心原生/代码生成包的 allowBuilds 白名单', () => {
    const yaml = readFileSync(join(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8');
    const requiredAllow = [
      "'@nestjs/core': true",
      "'@prisma/client': true",
      "'@prisma/engines': true",
      'esbuild: true',
      'prisma: true',
    ];
    for (const entry of requiredAllow) {
      expect(yaml, `pnpm-workspace.yaml 缺少 ${entry}`).toContain(entry);
    }
  });

  it('CI workflow 包含 prisma validate、lint、typecheck、test 与双端构建', () => {
    const ci = readFileSync(join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
    for (const cmd of [
      'prisma validate',
      'prisma generate',
      'pnpm run lint',
      'pnpm run typecheck',
      'pnpm run test',
      'build:weapp',
      'build:h5',
    ]) {
      expect(ci, `.github/workflows/ci.yml 缺少关键门禁步骤: ${cmd}`).toContain(cmd);
    }
  });

  it('组合根路由表：同一 method 下静态子路径必须注册在同前缀动态参数路径之前（防路由遮蔽）', () => {
    const app = buildApp({
      tokenSecret: DEFAULT_DEV_SECRET,
      wechat: stubWechat(),
      defaultTimezone: 'Asia/Shanghai',
    });
    const routes = app.routes;
    expect(routes.length).toBeGreaterThan(20);

    const violations: string[] = [];
    for (let i = 0; i < routes.length; i++) {
      const a = routes[i]!;
      const segA = a.path.split('/').filter(Boolean);
      if (!segA.some((s) => s.startsWith(':'))) continue;

      for (let j = i + 1; j < routes.length; j++) {
        const b = routes[j]!;
        if (b.method !== a.method) continue;
        const segB = b.path.split('/').filter(Boolean);
        if (segB.length !== segA.length) continue;

        let shadowed = true;
        let moreSpecific = false;
        for (let k = 0; k < segA.length; k++) {
          if (segA[k]!.startsWith(':')) {
            if (!segB[k]!.startsWith(':')) moreSpecific = true;
          } else if (segA[k] !== segB[k]) {
            shadowed = false;
            break;
          }
        }
        if (shadowed && moreSpecific) {
          violations.push(
            `${a.method} ${a.path} (index ${i}) 遮蔽了静态路由 ${b.path} (index ${j})`,
          );
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
