/**
 * 心愿 ↔ 行程 多对多关联 & 行程删除级联同步 · 客户端验收测试
 * ============================================================================
 * 覆盖：
 *   1. Mock 客户端：一个心愿关联两个行程 → tripIds 含两条、两行程分别 listWishes 均可见
 *   2. Mock 客户端：deleteTrip 删除第一个行程 → 剩余第二个；再删第二个 → 状态退回 OPEN
 *   3. Mock 客户端：ARCHIVED 心愿删除行程后状态保持 ARCHIVED
 *   4. Mock 客户端：toTripDraft 对已关联心愿可再转草稿且不丢弃旧关联
 *   5. HTTP 适配层：linkWishTrip / unlinkWishTrip 请求路径与方法正确；老后端仅回 tripId 时兜底 tripIds
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockClient } from '../mock';

const mockTaroRequest = vi.fn();
const storage = new Map<string, unknown>();

vi.mock('@tarojs/taro', () => ({
  default: {
    request: (...args: unknown[]) => mockTaroRequest(...args),
    getStorageSync: (k: string) => storage.get(k),
    setStorageSync: (k: string, v: unknown) => storage.set(k, v),
    removeStorageSync: (k: string) => storage.delete(k),
  },
}));

describe('心愿 ↔ 行程 多对多关联（客户端 QA 验收）', () => {
  describe('Mock 内存状态机', () => {
    it('心愿关联两个行程 → 删除第一个保留第二个 → 再删第二个退回 OPEN', async () => {
      const api = createMockClient();
      const t1 = await api.createTrip({ familyId: '10', title: '青岛看海' });
      const t2 = await api.createTrip({ familyId: '10', title: '厦门看海' });
      const w = await api.createWish({ familyId: '10', title: '带娃赶海' });
      expect(w.status).toBe('OPEN');
      expect(w.tripIds).toEqual([]);

      const linked1 = await api.linkWishTrip(w.id, t1.id);
      expect(linked1.status).toBe('ADOPTED');
      expect(linked1.tripIds).toEqual([t1.id]);

      const linked2 = await api.linkWishTrip(w.id, t2.id);
      expect(linked2.tripIds).toEqual([t1.id, t2.id]);

      // 两个行程下都能查到该心愿
      const list1 = await api.listWishes(undefined, t1.id);
      const list2 = await api.listWishes(undefined, t2.id);
      expect(list1.map((x) => x.id)).toContain(w.id);
      expect(list2.map((x) => x.id)).toContain(w.id);

      // 删除 t1 → 仅剩 t2，仍为 ADOPTED
      await api.deleteTrip(t1.id);
      const after1 = (await api.listWishes('10')).find((x) => x.id === w.id)!;
      expect(after1.tripIds).toEqual([t2.id]);
      expect(after1.tripId).toBe(t2.id);
      expect(after1.status).toBe('ADOPTED');

      // 删除 t2 → tripIds 清空，退回 OPEN
      await api.deleteTrip(t2.id);
      const after2 = (await api.listWishes('10')).find((x) => x.id === w.id)!;
      expect(after2.tripIds).toEqual([]);
      expect(after2.tripId).toBeUndefined();
      expect(after2.status).toBe('OPEN');
    });

    it('ARCHIVED 心愿删除行程后不退回 OPEN', async () => {
      const api = createMockClient();
      const t1 = await api.createTrip({ familyId: '10', title: '临时出行' });
      const w = await api.createWish({ familyId: '10', title: '旧想法', tripId: t1.id });
      await api.updateWish(w.id, { status: 'ARCHIVED' });

      await api.deleteTrip(t1.id);
      const after = (await api.listWishes('10')).find((x) => x.id === w.id)!;
      expect(after.tripIds).toEqual([]);
      expect(after.status).toBe('ARCHIVED');
    });

    it('已成行心愿可再次 toTripDraft，追加新行程且保留原有 tripIds', async () => {
      const api = createMockClient();
      const t1 = await api.createTrip({ familyId: '10', title: '第一次赶海' });
      const w = await api.createWish({ familyId: '10', title: '赶海', tripId: t1.id });

      const draft = await api.toTripDraft({ familyId: '10', wishIds: [w.id], title: '第二次赶海' });
      const updated = (await api.listWishes('10')).find((x) => x.id === w.id)!;
      expect(updated.tripIds).toEqual([t1.id, draft.trip.id]);
      expect(updated.status).toBe('ADOPTED');
    });
  });

  describe('HTTP 适配层', () => {
    beforeEach(() => {
      mockTaroRequest.mockReset();
      storage.clear();
    });

    it('linkWishTrip / unlinkWishTrip 走正确端点，且兼容老后端仅返回 tripId', async () => {
      const { createHttpClient } = await import('../http');
      const api = createHttpClient();

      // 模拟新后端返回 tripIds
      mockTaroRequest.mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            wish: {
              id: '201',
              familyId: '10',
              tripId: '102',
              tripIds: ['101', '102'],
              title: '赶海',
              status: 'PLANNED',
              voteCount: 3,
              votedByMe: true,
            },
          },
        },
      });
      const linked = await api.linkWishTrip('201', '102');
      expect(mockTaroRequest).toHaveBeenLastCalledWith(
        expect.objectContaining({
          method: 'POST',
          url: expect.stringMatching(/\/wishes\/201\/trips$/),
          data: { tripId: '102' },
        }),
      );
      expect(linked.tripIds).toEqual(['101', '102']);
      expect(linked.status).toBe('ADOPTED');

      // 模拟老后端只返回 tripId 不返回 tripIds → 兜底成 [tripId]
      mockTaroRequest.mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            wish: {
              id: '201',
              familyId: '10',
              tripId: '101',
              title: '赶海',
              status: 'PLANNED',
              voteCount: 3,
              myVoted: true,
            },
          },
        },
      });
      const unlinked = await api.unlinkWishTrip('201', '102');
      expect(mockTaroRequest).toHaveBeenLastCalledWith(
        expect.objectContaining({
          method: 'DELETE',
          url: expect.stringMatching(/\/wishes\/201\/trips\/102$/),
        }),
      );
      expect(unlinked.tripIds).toEqual(['101']);
      expect(unlinked.tripId).toBe('101');
    });
  });
});
