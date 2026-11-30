/**
 * ensureFamily · 家庭可选（2026-11-30）
 * ============================================================================
 * 守两件事：
 *   1. 已有家庭时直接用，不重复建；
 *   2. 没有家庭时自动建一个「我的家庭」；并发调用只建一次（单航班）。
 */

import { describe, expect, it } from 'vitest';

import { DEFAULT_FAMILY_NAME, ensureFamily } from '../family';
import type { Family } from '../types';

function family(id: string, name: string): Family {
  return { id, name, ownerUserId: '1', memberCount: 1, inviteCode: 'ABC12345' };
}

/** 最小可用的家庭客户端桩：只实现 ensureFamily 用到的两个方法 */
function fakeClient(initial: Family[]) {
  const families = [...initial];
  let created = 0;
  return {
    families,
    get createdCount() {
      return created;
    },
    async listFamilies() {
      return [...families];
    },
    async createFamily(input: { name: string }) {
      created += 1;
      // 模拟真实网络往返，给「并发只建一次」留出交错窗口
      await new Promise((resolve) => setTimeout(resolve, 5));
      const f = family(`f${families.length + 1}`, input.name);
      families.push(f);
      return f;
    },
  };
}

describe('ensureFamily · 没有家庭也能直接使用', () => {
  it('已有家庭时返回第一个，不新建', async () => {
    const client = fakeClient([family('10', '我们一家'), family('11', '爸妈家')]);
    const got = await ensureFamily(client);
    expect(got.id).toBe('10');
    expect(client.createdCount).toBe(0);
  });

  it('没有家庭时自动建「我的家庭」，后续调用复用已有家庭', async () => {
    const client = fakeClient([]);
    const got = await ensureFamily(client);
    expect(got.name).toBe(DEFAULT_FAMILY_NAME);
    expect(client.createdCount).toBe(1);

    const again = await ensureFamily(client);
    expect(again.id).toBe(got.id);
    expect(client.createdCount).toBe(1);
  });

  it('并发调用只建一个家庭', async () => {
    const client = fakeClient([]);
    const [a, b, c] = await Promise.all([
      ensureFamily(client),
      ensureFamily(client),
      ensureFamily(client),
    ]);
    expect(new Set([a.id, b.id, c.id]).size).toBe(1);
    expect(client.createdCount).toBe(1);
    expect(client.families).toHaveLength(1);
  });

  it('创建失败后不残留单航班，重试可成功', async () => {
    const families: Family[] = [];
    let attempts = 0;
    const client = {
      async listFamilies() {
        return [...families];
      },
      async createFamily(input: { name: string }) {
        attempts += 1;
        if (attempts === 1) throw new Error('网络开小差');
        const f = family('f1', input.name);
        families.push(f);
        return f;
      },
    };

    await expect(ensureFamily(client)).rejects.toThrow('网络开小差');
    const retried = await ensureFamily(client);
    expect(retried.name).toBe(DEFAULT_FAMILY_NAME);
    expect(attempts).toBe(2);
  });
});
