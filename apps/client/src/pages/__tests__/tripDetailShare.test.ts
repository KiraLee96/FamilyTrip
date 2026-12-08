/**
 * 行程详情页 · 转发注册回归（2026-12-08，P2 反馈）
 * ============================================================================
 * 守住一个构建期约束：Taro 默认不会给页面挂 onShareAppMessage，只在构建期
 * 发现「页面源码里直接出现 useShareAppMessage」或「页面配置里
 * enableShareAppMessage 为 true」时才挂。两者都没有时，微信右上角「···」里的
 * 「转发给朋友」就是灰色不可点的 —— 这正是本次反馈的现象。
 *
 * 页面曾用共用包装 hook 注册转发，源码里没有 API 字面量，构建产物因此没有
 * enableShareAppMessage，菜单变灰。这里把「字面量 + 页面配置」两条路径都钉住，
 * 防止以后再把注册收进包装 hook 时静默失效。
 *
 * 不含朋友圈（onShareTimeline）：朋友圈单页模式无登录态，本页需要登录，见
 * TripDetailPage.tsx / TripDetailPage.config.ts 里的说明。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

function readSibling(file: string): string {
  return readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
}

describe('TripDetailPage 转发注册', () => {
  it('页面源码直接注册转发（Taro 按字面量识别）', () => {
    const page = readSibling('../TripDetailPage.tsx');
    expect(page).toContain('Taro.useShareAppMessage(');
  });

  it('页面配置声明转发能力，避免改用包装 hook 后菜单再次变灰', () => {
    const config = readSibling('../TripDetailPage.config.ts');
    expect(config).toContain('enableShareAppMessage: true');
  });
});
