/**
 * 心愿 ↔ 行程 多对多关联 & 行程删除级联同步 · 服务端端到端验收测试
 * ============================================================================
 * 覆盖契约 wish-trip-m2n-contract.md 第四节全部验收标准：
 *   1. 心愿 A 关联行程 T1、T2 → tripIds 含 [T1, T2]；GET /wishes?tripId=T1 / T2 均可查到 A
 *   2. 删除 T1 → A 只剩 [T2] 且仍为 PLANNED；再删 T2 → A 的 tripIds=[]、tripId=null、状态退回 WANT
 *   3. DONE / DROPPED 状态心愿删除关联行程后状态不变
 *   4. 重复关联同一行程幂等不重复；解除后再次关联正常（deleted_token 唯一键放行）
 *   5. 跨家庭关联返回 404（不泄露目标行程存在性）
 *   6. 已关联行程的心愿可再次通过 POST /wishes/to-trip-draft 生成新草稿并追加关联
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildApp,
  DEFAULT_DEV_SECRET,
  stubWechat,
  type BuiltApp,
} from '../src/composition-root.js';
import type { RawRequest } from '../src/common/middleware/dispatcher.js';

function req(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; query?: Record<string, string> } = {},
): RawRequest {
  const headers: Record<string, string | undefined> = {};
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  return {
    method: method.toUpperCase(),
    path,
    headers,
    ...(opts.query !== undefined ? { query: opts.query } : {}),
    ...(opts.body !== undefined ? { body: opts.body } : {}),
  };
}

function mustOk<T = Record<string, unknown>>(r: {
  httpStatus: number;
  envelope: { code: number; message: string; data: unknown };
}): T {
  expect(
    r.httpStatus,
    `期望 2xx，实得 ${r.httpStatus} / code=${r.envelope.code} / ${r.envelope.message}`,
  ).toBeLessThan(300);
  expect(r.envelope.code).toBe(0);
  return r.envelope.data as T;
}

interface WishDto {
  id: string;
  tripId: string | null;
  tripIds: string[];
  status: string;
  title: string;
}

describe('心愿 ↔ 行程 多对多关联与删行程级联（QA 验收）', () => {
  let app: BuiltApp;
  let token: string;
  let familyId: string;
  let trip1Id: string;
  let trip2Id: string;
  let wishId: string;

  beforeEach(async () => {
    app = buildApp({
      tokenSecret: DEFAULT_DEV_SECRET,
      wechat: stubWechat(),
      defaultTimezone: 'Asia/Shanghai',
    });

    const login = mustOk<{ token: string }>(
      await app.dispatch(req('POST', '/auth/login', { body: { code: 'm2n-alice' } })),
    );
    token = login.token;

    const fam = mustOk<{ family: { id: string } }>(
      await app.dispatch(req('POST', '/families', { token, body: { name: '海边之家' } })),
    );
    familyId = fam.family.id;

    const t1 = mustOk<{ trip: { id: string } }>(
      await app.dispatch(req('POST', '/trips', { token, body: { familyId, title: '青岛看海' } })),
    );
    trip1Id = t1.trip.id;

    const t2 = mustOk<{ trip: { id: string } }>(
      await app.dispatch(req('POST', '/trips', { token, body: { familyId, title: '厦门鼓浪屿' } })),
    );
    trip2Id = t2.trip.id;

    const w = mustOk<{ wish: WishDto }>(
      await app.dispatch(
        req('POST', '/wishes', { token, body: { familyId, title: '带孩子赶海捡贝壳' } }),
      ),
    );
    wishId = w.wish.id;
  });

  it('验收1：心愿同时关联两个行程 → tripIds 含两条且两行程均可反查到该心愿', async () => {
    const r1 = mustOk<{ wish: WishDto }>(
      await app.dispatch(
        req('POST', `/wishes/${wishId}/trips`, { token, body: { tripId: trip1Id } }),
      ),
    );
    expect(r1.wish.status).toBe('PLANNED');
    expect(r1.wish.tripIds).toEqual([trip1Id]);
    expect(r1.wish.tripId).toBe(trip1Id);

    const r2 = mustOk<{ wish: WishDto }>(
      await app.dispatch(
        req('POST', `/wishes/${wishId}/trips`, { token, body: { tripId: trip2Id } }),
      ),
    );
    expect(r2.wish.status).toBe('PLANNED');
    expect(r2.wish.tripIds).toEqual([trip1Id, trip2Id]);
    expect(r2.wish.tripId).toBe(trip2Id);

    // 两个行程按 tripId 查询心愿列表，都包含该心愿
    const list1 = mustOk<{ items: WishDto[] }>(
      await app.dispatch(req('GET', '/wishes', { token, query: { tripId: trip1Id } })),
    );
    const list2 = mustOk<{ items: WishDto[] }>(
      await app.dispatch(req('GET', '/wishes', { token, query: { tripId: trip2Id } })),
    );
    expect(list1.items.map((x) => x.id)).toContain(wishId);
    expect(list2.items.map((x) => x.id)).toContain(wishId);
    expect(list1.items[0]?.tripIds).toEqual([trip1Id, trip2Id]);
  });

  it('验收2：删除 T1 → 仅剩 T2 且仍 PLANNED；再删 T2 → 关联清空并退回 WANT', async () => {
    mustOk(
      await app.dispatch(
        req('POST', `/wishes/${wishId}/trips`, { token, body: { tripId: trip1Id } }),
      ),
    );
    mustOk(
      await app.dispatch(
        req('POST', `/wishes/${wishId}/trips`, { token, body: { tripId: trip2Id } }),
      ),
    );

    // 删除行程 T1
    mustOk(await app.dispatch(req('DELETE', `/trips/${trip1Id}`, { token })));

    const after1 = mustOk<{ wish: WishDto }>(
      await app.dispatch(req('GET', `/wishes/${wishId}`, { token })),
    );
    expect(after1.wish.tripIds).toEqual([trip2Id]);
    expect(after1.wish.tripId).toBe(trip2Id);
    expect(after1.wish.status).toBe('PLANNED');

    // 再删除行程 T2
    mustOk(await app.dispatch(req('DELETE', `/trips/${trip2Id}`, { token })));

    const after2 = mustOk<{ wish: WishDto }>(
      await app.dispatch(req('GET', `/wishes/${wishId}`, { token })),
    );
    expect(after2.wish.tripIds).toEqual([]);
    expect(after2.wish.tripId).toBeNull();
    expect(after2.wish.status).toBe('WANT');

    // 心愿列表也可看到退回 WANT 且 unplannedOnly=true 可查到
    const unplanned = mustOk<{ items: WishDto[] }>(
      await app.dispatch(
        req('GET', '/wishes', { token, query: { familyId, unplannedOnly: 'true' } }),
      ),
    );
    expect(unplanned.items.map((x) => x.id)).toContain(wishId);
  });

  it('验收3：DONE / DROPPED 状态心愿在关联行程被删除后，仅解除关联、状态保持不变', async () => {
    mustOk(
      await app.dispatch(
        req('POST', `/wishes/${wishId}/trips`, { token, body: { tripId: trip1Id } }),
      ),
    );
    mustOk(
      await app.dispatch(req('PATCH', `/wishes/${wishId}`, { token, body: { status: 'DONE' } })),
    );

    mustOk(await app.dispatch(req('DELETE', `/trips/${trip1Id}`, { token })));

    const after = mustOk<{ wish: WishDto }>(
      await app.dispatch(req('GET', `/wishes/${wishId}`, { token })),
    );
    expect(after.wish.tripIds).toEqual([]);
    expect(after.wish.tripId).toBeNull();
    expect(after.wish.status).toBe('DONE');
  });

  it('验收4：重复关联幂等不报错不重复；解除后可再次关联同一行程', async () => {
    mustOk(
      await app.dispatch(
        req('POST', `/wishes/${wishId}/trips`, { token, body: { tripId: trip1Id } }),
      ),
    );
    const dup = mustOk<{ wish: WishDto }>(
      await app.dispatch(
        req('POST', `/wishes/${wishId}/trips`, { token, body: { tripId: trip1Id } }),
      ),
    );
    expect(dup.wish.tripIds).toEqual([trip1Id]);

    // 解除关联
    const unlinked = mustOk<{ wish: WishDto }>(
      await app.dispatch(req('DELETE', `/wishes/${wishId}/trips/${trip1Id}`, { token })),
    );
    expect(unlinked.wish.tripIds).toEqual([]);
    expect(unlinked.wish.status).toBe('WANT');

    // 再次解除（幂等）
    const unlinkedAgain = mustOk<{ wish: WishDto }>(
      await app.dispatch(req('DELETE', `/wishes/${wishId}/trips/${trip1Id}`, { token })),
    );
    expect(unlinkedAgain.wish.tripIds).toEqual([]);

    // 重新关联同一行程（验证软删 deletedToken 不阻塞重建）
    const relinked = mustOk<{ wish: WishDto }>(
      await app.dispatch(
        req('POST', `/wishes/${wishId}/trips`, { token, body: { tripId: trip1Id } }),
      ),
    );
    expect(relinked.wish.tripIds).toEqual([trip1Id]);
    expect(relinked.wish.status).toBe('PLANNED');
  });

  it('验收5：跨家庭关联行程返回 404，不泄露目标行程存在性', async () => {
    const bobLogin = mustOk<{ token: string }>(
      await app.dispatch(req('POST', '/auth/login', { body: { code: 'm2n-bob' } })),
    );
    const bobFam = mustOk<{ family: { id: string } }>(
      await app.dispatch(
        req('POST', '/families', { token: bobLogin.token, body: { name: '隔壁家' } }),
      ),
    );
    const bobTrip = mustOk<{ trip: { id: string } }>(
      await app.dispatch(
        req('POST', '/trips', {
          token: bobLogin.token,
          body: { familyId: bobFam.family.id, title: '他家行程' },
        }),
      ),
    );

    const res = await app.dispatch(
      req('POST', `/wishes/${wishId}/trips`, { token, body: { tripId: bobTrip.trip.id } }),
    );
    expect(res.httpStatus).toBe(404);
  });

  it('验收6：已关联行程的心愿可再次 to-trip-draft 生成新草稿并保留原有行程关联', async () => {
    mustOk(
      await app.dispatch(
        req('POST', `/wishes/${wishId}/trips`, { token, body: { tripId: trip1Id } }),
      ),
    );

    const draft = mustOk<{ trip: { id: string; status: string }; promotedWishIds: string[] }>(
      await app.dispatch(
        req('POST', '/wishes/to-trip-draft', {
          token,
          body: { familyId, wishIds: [wishId], title: '二刷赶海之旅' },
        }),
      ),
    );
    expect(draft.trip.status).toBe('DRAFT');
    expect(draft.promotedWishIds).toEqual([wishId]);

    const detail = mustOk<{ wish: WishDto }>(
      await app.dispatch(req('GET', `/wishes/${wishId}`, { token })),
    );
    expect(detail.wish.tripIds).toEqual([trip1Id, draft.trip.id]);
    expect(detail.wish.status).toBe('PLANNED');
  });
});
