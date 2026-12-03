/**
 * `listMemories` · 家庭 id 过期时的自愈（2026-12-03 真机 404 回归）
 * ============================================================================
 * 线上现象：真机调试 Console 红一条
 *   `GET https://api.familytripallinone.cn/api/memories?familyId=...&type=ANNUAL&year=2026 404`
 * 服务端实测该路由**存在**（不带凭证回 4010 而不是 4040），所以这条 404 是
 * 成员校验给出的「资源不存在」：客户端把「我的第一个家庭」缓存在模块内存里，
 * 家庭在别处变了（另一台设备解散 / 被移出 / 换账号）后这份缓存就过期了。
 *
 * 契约（本文件锁住）：
 *   ① 4040 → 丢掉家庭 id 缓存、重新解析、**重试一次**，成功则正常返回；
 *   ② 重试仍 4040 → 抛 4040（最多两次请求，不成环）；
 *   ③ 非 4040（如 5000 / 4010）→ **不重试**，别把真错误吞成空数据；
 *   ④ 重试时 query（type/year）原样带上，不能退化成「全量列表」。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

interface TaroRequest {
  url: string;
  method?: string;
  header?: Record<string, string>;
  data?: unknown;
}

let handler: (opt: TaroRequest) => { statusCode: number; data: unknown } = () => ({
  statusCode: 200,
  data: { code: 0, message: 'ok', data: { items: [], meta: {} } },
});

vi.mock('@tarojs/taro', () => ({
  default: {
    request: (opt: TaroRequest) => Promise.resolve(handler(opt)),
    removeStorageSync: (): void => undefined,
    setStorageSync: (): void => undefined,
    getStorageSync: (): string => '',
  },
}));

import { createHttpClient, resetFamilyIdCache } from '../http';

const api = createHttpClient();

const NOT_FOUND = { code: 4040, message: '资源不存在', data: null, meta: {} };

function ok(data: unknown) {
  return { statusCode: 200, data: { code: 0, message: 'ok', data } };
}

function familiesPage(ids: string[]) {
  return ok({ items: ids.map((id) => ({ id })), meta: {} });
}

describe('listMemories · 家庭 id 过期 → 刷新并重试一次', () => {
  beforeEach(() => {
    resetFamilyIdCache();
  });

  it('① 第一次 4040 → 重解析家庭 id 后成功，且 query 原样保留', async () => {
    const urls: string[] = [];
    let familyRounds = 0;

    handler = (opt) => {
      urls.push(opt.url);
      if (opt.url.includes('/families')) {
        // 第二次解析时家庭已变（旧家庭被解散/被移出）
        const ids = familyRounds === 0 ? ['100'] : ['200'];
        familyRounds += 1;
        return familiesPage(ids);
      }
      if (opt.url.includes('familyId=100')) return { statusCode: 404, data: NOT_FOUND };
      return ok({ items: [], meta: { total: 0 } });
    };

    await expect(api.listMemories({ type: 'ANNUAL', year: 2026 })).resolves.toEqual([]);

    const memoryCalls = urls.filter((u) => u.includes('/memories'));
    expect(memoryCalls).toHaveLength(2);
    expect(memoryCalls[0]).toContain('familyId=100');
    expect(memoryCalls[1]).toContain('familyId=200');
    // 重试不能丢掉筛选条件，否则会退化成「全量列表」被当成「本年回忆」
    expect(memoryCalls[1]).toContain('type=ANNUAL');
    expect(memoryCalls[1]).toContain('year=2026');
  });

  it('② 重试仍 4040 → 抛 4040，且最多两次 /memories', async () => {
    const urls: string[] = [];
    handler = (opt) => {
      urls.push(opt.url);
      if (opt.url.includes('/families')) return familiesPage(['100']);
      return { statusCode: 404, data: NOT_FOUND };
    };

    await expect(api.listMemories()).rejects.toMatchObject({ code: 4040 });
    expect(urls.filter((u) => u.includes('/memories'))).toHaveLength(2);
  });

  it('③ 非 4040 错误不触发重试', async () => {
    const urls: string[] = [];
    handler = (opt) => {
      urls.push(opt.url);
      if (opt.url.includes('/families')) return familiesPage(['100']);
      return {
        statusCode: 500,
        data: { code: 5000, message: '服务内部错误', data: null, meta: {} },
      };
    };

    await expect(api.listMemories()).rejects.toMatchObject({ code: 5000 });
    expect(urls.filter((u) => u.includes('/memories'))).toHaveLength(1);
  });
});
