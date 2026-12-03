/**
 * memory 域 · 列表 / 详情回归（`GET /memories`、`GET /memories/:id`）
 * ============================================================================
 * 为什么要补这组用例：
 *   线上真机调试出现 `GET /api/memories?familyId=...&type=ANNUAL&year=...` 404。
 *   排查后确认**路由在、鉴权通**（不带凭证实测回 4010），所以 404 只可能来自
 *   成员校验；而 `GET /memories` 此前**一条测试都没有** —— 列表路径属于
 *   「测试绿、线上红」的盲区（与 snap_key 那次同型：内存驱动不校验，
 *   没用例就没人发现）。
 *
 * 锁住的契约：
 *   ① 家庭成员（含 OWNER / MEMBER）→ 200，且 `type`+`year` 过滤生效；
 *   ② 代管家长（虚拟成员行的 managedBy）→ 200 —— 与 wish / media / trip 同口径，
 *      缺这条会把「我只代管这个家」的家长判成 404；
 *   ③ 非成员 → 404 `{code:4040}`，且与「不存在」逐字节一致（不泄露家庭存在性）；
 *   ④ 详情返回快照，非成员同样 404。
 */

import { describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/composition-root.js';
import { MemoryTableDriver } from '../src/common/db/table-client.js';
import { mustOk, req, scaffold, type DispatchResult } from './helpers.js';

function freshApp(): BuiltApp {
  return buildApp({ driver: new MemoryTableDriver(), mediaPublicBaseUrl: 'https://media.test' });
}

interface ListPage {
  items: Array<Record<string, unknown>>;
  meta: { total: number };
}

function listMemories(
  app: BuiltApp,
  token: string,
  query: Record<string, string>,
): Promise<DispatchResult> {
  return app.dispatch(req('GET', '/memories', { token, query }));
}

describe('GET /memories —— 列表', () => {
  it('家庭成员：空列表返回 200 + 空 items（不是 404）', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'mem-list-empty');

    const r = await listMemories(app, s.token, { familyId: s.familyId });

    expect(r.httpStatus).toBe(200);
    const page = r.envelope.data as ListPage;
    expect(page.items).toEqual([]);
    expect(page.meta.total).toBe(0);
  });

  it('type + year 过滤生效：只回当年年度回忆，摘要不含整份快照', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'mem-list-filter');

    // 先造 2026 的年度回忆，再查
    mustOk(
      await app.dispatch(
        req('POST', '/memories/generate-annual', {
          token: s.token,
          body: { familyId: s.familyId, year: 2026 },
        }),
      ),
    );

    const hit = mustOk<ListPage>(
      await listMemories(app, s.token, {
        familyId: s.familyId,
        type: 'ANNUAL',
        year: '2026',
      }),
    );
    expect(hit.items).toHaveLength(1);
    expect(hit.items[0]?.['year']).toBe(2026);
    expect(hit.items[0]?.['type']).toBe('ANNUAL');
    // 列表项只带摘要（省流量）：整份 snapshotJson 不出现在列表里
    // （`toListItem` 把它置成 undefined —— JSON 序列化时整键消失）
    expect(hit.items[0]?.['snapshotJson']).toBeUndefined();
    expect(hit.items[0]?.['summary']).toBeTypeOf('object');

    // 换一年 / 换类型都不该命中
    const miss = mustOk<ListPage>(
      await listMemories(app, s.token, {
        familyId: s.familyId,
        type: 'ANNUAL',
        year: '2025',
      }),
    );
    expect(miss.items).toEqual([]);
  });

  it('代管家长（managedBy）也能看：与 wish / media / trip 同口径', async () => {
    const app = freshApp();
    const owner = await scaffold(app, 'mem-list-owner');
    // 另一个真实账号，只被记为「代管人」，本身不是这个家庭的成员行
    const login = mustOk<{ token: string; user: { id: string } }>(
      await app.dispatch(req('POST', '/auth/login', { body: { code: 'mem-list-manager' } })),
    );

    await app.driver.insert('familyMember', {
      id: 9_000_000_000_000_000_001n,
      familyId: BigInt(owner.familyId),
      userId: null,
      role: 'MEMBER',
      isVirtual: true,
      managedBy: BigInt(login.user.id),
      displayName: '代管的孩子',
      joinedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    });

    const r = await listMemories(app, login.token, { familyId: owner.familyId });

    expect(r.httpStatus).toBe(200);
    expect((r.envelope.data as ListPage).items).toEqual([]);
  });

  it('非成员：404 且信封是 4040（与「不存在」同形，不泄露家庭是否存在）', async () => {
    const app = freshApp();
    const owner = await scaffold(app, 'mem-list-owner2');
    const outsider = await scaffold(app, 'mem-list-outsider');

    const r = await listMemories(app, outsider.token, { familyId: owner.familyId });

    expect(r.httpStatus).toBe(404);
    expect(r.envelope.code).toBe(4040);
    expect(r.envelope.message).toBe('资源不存在');
  });
});

describe('GET /memories/:id —— 详情', () => {
  it('成员可取快照；非成员 404', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'mem-detail');
    const generated = mustOk<{ memory: Record<string, unknown> }>(
      await app.dispatch(
        req('POST', '/memories/generate-annual', {
          token: s.token,
          body: { familyId: s.familyId, year: 2026 },
        }),
      ),
    );
    const memoryId = generated.memory['id'] as string;

    const mine = await app.dispatch(req('GET', `/memories/${memoryId}`, { token: s.token }));
    expect(mine.httpStatus).toBe(200);
    const detail = mine.envelope.data as { memory: Record<string, unknown>; snapshot: unknown };
    expect(detail.memory['id']).toBe(memoryId);
    expect(detail.snapshot).toMatchObject({ type: 'ANNUAL', year: 2026 });

    const outsider = await scaffold(app, 'mem-detail-outsider');
    const denied = await app.dispatch(
      req('GET', `/memories/${memoryId}`, { token: outsider.token }),
    );
    expect(denied.httpStatus).toBe(404);
    expect(denied.envelope.code).toBe(4040);
  });
});
