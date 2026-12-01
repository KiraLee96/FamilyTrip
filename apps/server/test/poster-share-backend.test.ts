/**
 * D-2026-11-19-01 · 行程长图分享增强 · 后端配套回归
 * ============================================================================
 * 覆盖两项 P2：
 *   P2-1 `posterTitle` 持久化：写入 / GET 带出 / 空值归一 / 不传不改 / CAS 不破坏
 *   P2-2 `poster_event` 埋点：三事件落库 / 分档 / 幂等 / 隐私 / 越权 trip / 静默
 *
 * 🔴 隐私断言是硬门槛：落库物理行里不得出现封面标题正文、精确长度或精确条目数。
 */

import { describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/composition-root.js';
import { MemoryTableDriver } from '../src/common/db/table-client.js';
import type { DomainContext } from '../src/domains/domain-context.js';
import { AnalyticsService } from '../src/domains/analytics/analytics.service.js';
import { dumpTable, mustOk, req, scaffold, type Scaffold } from './helpers.js';

function freshApp(): BuiltApp {
  return buildApp({ driver: new MemoryTableDriver(), mediaPublicBaseUrl: 'https://media.test' });
}

/** 从物理行取当前 version（CAS 必传，不能猜） */
function versionOf(app: BuiltApp, tripId: string): number {
  const row = dumpTable(app, 'trip').find((r) => String(r['id']) === tripId);
  expect(row, '脚手架行程行应存在').toBeDefined();
  return Number(row!['version'] ?? 0);
}

function patchTrip(app: BuiltApp, s: Scaffold, patch: Record<string, unknown>) {
  return app.dispatch(
    req('PATCH', `/trips/${s.tripId}`, {
      token: s.token,
      body: { version: versionOf(app, s.tripId), ...patch },
    }),
  );
}

function detailTrip(app: BuiltApp, s: Scaffold) {
  return app.dispatch(req('GET', `/trips/${s.tripId}`, { token: s.token }));
}

interface ReportResult {
  recorded: boolean;
  duplicate: boolean;
}

function report(app: BuiltApp, s: Scaffold, body: Record<string, unknown>, requestId?: string) {
  const r = req('POST', '/analytics/poster-events', { token: s.token, body });
  if (requestId !== undefined) r.headers['x-request-id'] = requestId;
  return app.dispatch(r);
}

/** 物理行转可序列化文本，用于「正文绝不落库」的兜底断言 */
function rowText(row: Record<string, unknown>): string {
  return JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

// ─────────────────────────────────────────────────────────────────────────────
// P2-1
// ─────────────────────────────────────────────────────────────────────────────

describe('P2-1 · 封面标题持久化', () => {
  it('新建行程 posterTitle 为 null（内存驱动与 MySQL 出参形状一致）', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-p21-new');
    const d = mustOk<{ trip: Record<string, unknown> }>(await detailTrip(app, s));
    expect(d.trip['posterTitle']).toBeNull();
  });

  it('PATCH 写入 → GET 带出，CAS version 递增', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-p21-write');

    const patched = mustOk<{ trip: Record<string, unknown> }>(
      await patchTrip(app, s, { posterTitle: '周末去哪儿' }),
    );
    expect(patched.trip['posterTitle']).toBe('周末去哪儿');
    expect(Number(patched.trip['version'])).toBe(1);

    const d = mustOk<{ trip: Record<string, unknown> }>(await detailTrip(app, s));
    expect(d.trip['posterTitle']).toBe('周末去哪儿');
    expect(d.trip['title']).toBe('poster-p21-write 出行'); // 行程标题未被覆盖
  });

  it.each([
    ['空串', ''],
    ['纯空白', '   '],
    ['显式 null', null],
  ])('%s 归一为 null（前端回退 trip.title）', async (_label, value) => {
    const app = freshApp();
    const s = await scaffold(app, `poster-p21-empty-${_label}`);
    await patchTrip(app, s, { posterTitle: '先写一个标题' });
    const r = mustOk<{ trip: Record<string, unknown> }>(
      await patchTrip(app, s, { posterTitle: value }),
    );
    expect(r.trip['posterTitle']).toBeNull();
  });

  it('不传 posterTitle 时该列保持不变', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-p21-keep');
    await patchTrip(app, s, { posterTitle: '别动我' });

    const r = mustOk<{ trip: Record<string, unknown> }>(
      await patchTrip(app, s, { title: '改个行程名' }),
    );
    expect(r.trip['posterTitle']).toBe('别动我');
    expect(r.trip['title']).toBe('改个行程名');
  });

  it('CAS 仍然生效：旧 version 改标题 → 409', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-p21-cas');
    const stale = versionOf(app, s.tripId);
    await patchTrip(app, s, { posterTitle: '第一次' });

    const r = await app.dispatch(
      req('PATCH', `/trips/${s.tripId}`, {
        token: s.token,
        body: { version: stale, posterTitle: '第二次' },
      }),
    );
    expect(r.httpStatus).toBe(409);
    const d = mustOk<{ trip: Record<string, unknown> }>(await detailTrip(app, s));
    expect(d.trip['posterTitle']).toBe('第一次');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// P2-2
// ─────────────────────────────────────────────────────────────────────────────

describe('P2-2 · 长图分享埋点', () => {
  it('poster_generated 落库：只有分档，没有精确值与封面正文', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-ev-gen');

    const r = mustOk<ReportResult>(
      await report(
        app,
        s,
        {
          eventType: 'poster_generated',
          tripId: s.tripId,
          itemCount: 7,
          titleLength: 12,
          // 前端误传正文：Zod 默认 strip，且 schema 里根本没有这个字段
          title: '绝密封面标题',
        },
        'gen-1',
      ),
    );
    expect(r).toEqual({ recorded: true, duplicate: false });

    const rows = dumpTable(app, 'posterEvent');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row['eventType']).toBe('poster_generated');
    expect(String(row['userId'])).toBe(s.userId);
    expect(String(row['tripId'])).toBe(s.tripId);
    expect(row['itemCountBucket']).toBe('6-15');
    expect(row['titleLengthBucket']).toBe('11-20');
    expect(row['title']).toBeUndefined();
    expect(row['titleLength']).toBeUndefined();
    expect(row['itemCount']).toBeUndefined();
    expect(rowText(row)).not.toContain('绝密封面标题');
  });

  it('同一 requestId 重复上报只落一行，第二次 duplicate=true', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-ev-idem');
    const body = { eventType: 'poster_saved', tripId: s.tripId, platform: 'weapp' };

    const first = mustOk<ReportResult>(await report(app, s, body, 'save-1'));
    const second = mustOk<ReportResult>(await report(app, s, body, 'save-1'));
    expect(first).toEqual({ recorded: true, duplicate: false });
    expect(second).toEqual({ recorded: false, duplicate: true });
    expect(dumpTable(app, 'posterEvent')).toHaveLength(1);
  });

  it('同一 requestId 的三个不同事件各自落一行（幂等粒度 = 一次事件）', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-ev-scope');

    await report(app, s, { eventType: 'poster_generated', tripId: s.tripId }, 'click-1');
    await report(app, s, { eventType: 'poster_saved', tripId: s.tripId }, 'click-1');
    await report(app, s, { eventType: 'poster_shared', tripId: s.tripId }, 'click-1');

    expect(dumpTable(app, 'posterEvent')).toHaveLength(3);
  });

  it('无 X-Request-Id 时不启用幂等（两行都落，语义与 idempotency 一致）', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-ev-nokey');
    const body = { eventType: 'poster_shared', tripId: s.tripId, channel: 'wechat' };

    await report(app, s, body);
    await report(app, s, body);
    expect(dumpTable(app, 'posterEvent')).toHaveLength(2);
  });

  it('按事件类型裁剪字段：saved 只留 platform，shared 只留 channel', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-ev-shape');

    await report(
      app,
      s,
      {
        eventType: 'poster_saved',
        tripId: s.tripId,
        platform: 'h5',
        channel: 'wechat', // 混填，应被裁掉
        itemCount: 3,
      },
      'shape-1',
    );
    await report(
      app,
      s,
      {
        eventType: 'poster_shared',
        tripId: s.tripId,
        channel: 'system',
        platform: 'weapp', // 混填，应被裁掉
      },
      'shape-2',
    );

    const rows = dumpTable(app, 'posterEvent');
    expect(rows).toHaveLength(2);
    const saved = rows.find((r) => r['eventType'] === 'poster_saved')!;
    const shared = rows.find((r) => r['eventType'] === 'poster_shared')!;
    expect(saved['platform']).toBe('h5');
    expect(saved['channel']).toBeNull();
    expect(saved['itemCountBucket']).toBeNull();
    expect(shared['channel']).toBe('system');
    expect(shared['platform']).toBeNull();
  });

  it('不存在的 tripId → 静默丢弃，0 行（垃圾数据不入库）', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-ev-badtrip');

    const r = mustOk<ReportResult>(
      await report(app, s, { eventType: 'poster_generated', tripId: '999999999' }, 'bad-1'),
    );
    expect(r).toEqual({ recorded: false, duplicate: false });
    expect(dumpTable(app, 'posterEvent')).toHaveLength(0);
  });

  it('非法 eventType / platform → 422（拒绝 ≠ 失败静默）', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-ev-invalid');

    const badType = await report(app, s, { eventType: 'poster_hacked', tripId: s.tripId });
    const badPlatform = await report(app, s, {
      eventType: 'poster_saved',
      tripId: s.tripId,
      platform: 'ios',
    });
    expect(badType.httpStatus).toBe(422);
    expect(badPlatform.httpStatus).toBe(422);
    expect(dumpTable(app, 'posterEvent')).toHaveLength(0);
  });

  it('未登录 → 401，userId 不采信请求体', async () => {
    const app = freshApp();
    const r = await app.dispatch(
      req('POST', '/analytics/poster-events', {
        body: { eventType: 'poster_generated', tripId: '1', userId: '2' },
      }),
    );
    expect(r.httpStatus).toBe(401);
  });

  it('埋点失败静默：DB 抛错不冒泡、返回 recorded=false', async () => {
    const svc = new AnalyticsService({
      ctx: {
        tx: () => Promise.reject(new Error('simulated 1054 / P2002')),
      } as unknown as DomainContext,
    });

    const r = await svc.report({
      userId: 1n,
      tripId: 2n,
      eventType: 'poster_saved',
      platform: 'weapp',
      requestId: 'fail-1',
    });
    expect(r).toEqual({ recorded: false, duplicate: false });
  });

  it('埋点不写 change_log（不制造同步游标假信号）', async () => {
    const app = freshApp();
    const s = await scaffold(app, 'poster-ev-changelog');
    const before = dumpTable(app, 'changeLog').length;

    await report(app, s, { eventType: 'poster_generated', tripId: s.tripId }, 'cl-1');

    expect(dumpTable(app, 'posterEvent')).toHaveLength(1);
    expect(dumpTable(app, 'changeLog')).toHaveLength(before);
  });
});
