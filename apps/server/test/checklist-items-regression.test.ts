/**
 * 行程清单回归：个人清单可直接新增；清单条目不设数量上限且整单展示。
 */

import { describe, expect, it } from 'vitest';

import { buildApp, type BuiltApp } from '../src/composition-root.js';
import { MemoryTableDriver } from '../src/common/db/table-client.js';
import { mustOk, req, scaffold } from './helpers.js';

function freshApp(): BuiltApp {
  return buildApp({ driver: new MemoryTableDriver(), mediaPublicBaseUrl: 'https://media.test' });
}

interface ChecklistRow {
  id: string;
  name: string;
  ownerId: string | null;
  kind: string;
  category?: string;
}

describe('行程清单新增与数量', () => {
  it('「要带的东西」选「仅我自己」、不选分组也能新增', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'check-pack-personal');

    const created = mustOk<ChecklistRow>(
      await app.dispatch(
        req('POST', '/checklists/items', {
          token: s.token,
          body: {
            tripId: s.tripId,
            familyId: s.familyId,
            name: '充电宝',
            scope: 'PERSONAL',
            kind: 'PACK',
          },
        }),
      ),
    );

    expect(created.name).toBe('充电宝');
    expect(created.ownerId).toBe(s.userId);
    expect(created.kind).toBe('PACK');
  });

  it('选择「仅我自己」新增时不传 ownerId 也能成功，归属当前用户', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'check-own');

    const created = mustOk<ChecklistRow>(
      await app.dispatch(
        req('POST', '/checklists/items', {
          token: s.token,
          body: {
            tripId: s.tripId,
            familyId: s.familyId,
            name: '防晒霜',
            scope: 'PERSONAL',
            kind: 'PACK',
            category: '洗护',
          },
        }),
      ),
    );

    expect(created.name).toBe('防晒霜');
    expect(created.ownerId).toBe(s.userId);
    expect(created.kind).toBe('PACK');
    expect(created.category).toBe('洗护');
  });

  it('全家可见的打包物品带分组也可以新增', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'check-pack');

    const created = mustOk<ChecklistRow>(
      await app.dispatch(
        req('POST', '/checklists/items', {
          token: s.token,
          body: {
            tripId: s.tripId,
            familyId: s.familyId,
            name: '身份证',
            scope: 'SHARED',
            kind: 'PACK',
            category: '证件',
          },
        }),
      ),
    );

    expect(created.name).toBe('身份证');
    expect(created.kind).toBe('PACK');
    expect(created.category).toBe('证件');
  });

  it('长期清单可保存、修改并引用超过 200 条，行程清单一次返回全部', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'check-many');
    const items = Array.from({ length: 230 }, (_, i) => ({ name: `物品${i + 1}`, quantity: 1 }));

    const created = mustOk<{ template: { id: string; version: number; items: typeof items } }>(
      await app.dispatch(
        req('POST', '/checklists/templates', {
          token: s.token,
          body: { familyId: s.familyId, name: '长假清单', scope: 'SHARED', items },
        }),
      ),
    );
    expect(created.template.items).toHaveLength(230);

    const updated = mustOk<{ template: { items: typeof items } }>(
      await app.dispatch(
        req('PATCH', `/checklists/templates/${created.template.id}`, {
          token: s.token,
          body: {
            version: created.template.version,
            items: [...items, { name: '第231件', quantity: 1 }],
          },
        }),
      ),
    );
    expect(updated.template.items).toHaveLength(231);

    const applied = mustOk<{ created: number }>(
      await app.dispatch(
        req('POST', '/checklists/templates/apply', {
          token: s.token,
          body: { templateId: created.template.id, tripId: s.tripId, familyId: s.familyId },
        }),
      ),
    );
    expect(applied.created).toBe(231);

    const allResult = await app.dispatch(
      req('GET', '/checklists/items', { token: s.token, query: { tripId: s.tripId } }),
    );
    const all = mustOk<ChecklistRow[]>(allResult);
    expect(all).toHaveLength(231);
    expect(all.map((it) => it.name)).toContain('第231件');
    expect(
      (allResult.envelope as typeof allResult.envelope & { meta?: { pageSize?: number } }).meta
        ?.pageSize,
    ).toBe(231);

    const result = await app.dispatch(
      req('GET', '/checklists/items', {
        token: s.token,
        query: { tripId: s.tripId, page: '1', pageSize: '100' },
      }),
    );
    const paged = mustOk<ChecklistRow[]>(result);
    expect(paged).toHaveLength(100);
    expect(
      (result.envelope as typeof result.envelope & { meta?: { total?: number } }).meta?.total,
    ).toBe(231);
  });
});
