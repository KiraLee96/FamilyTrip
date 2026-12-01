/**
 * analytics 域 · service（长图分享埋点 · D-2026-11-19-01 P2-2）
 * ============================================================================
 * 职责：把长图「生成 / 保存 / 分享」三类事件落为可统计的旁路数据。
 *
 * 设计要点：
 *
 * 🔴 隐私红线（派发单 §3）
 *   库里**没有**封面标题正文列，也没有精确长度列 —— `titleLength` /
 *   `itemCount` 只在内存里参与分档，落库的是 `*_bucket`（区间标签）。
 *   schema 层更彻底：请求体里根本没有 title 字段，多传也会被 Zod strip。
 *
 * 🔴 失败静默（派发单 §3 硬要求）
 *   埋点是旁路数据，任何失败（缺表 1054 / 唯一键竞态 P2002 / 事务异常）
 *   都必须被吞掉并返回 `recorded: false`，绝不向上抛 —— 否则客户端会
 *   因为一次埋点失败而中断用户正在进行的保存/分享动作。
 *
 * 🔴 幂等
 *   `scope` 经 `idempotencyKey()` 单点收敛，并带上 eventType：
 *   同一个 X-Request-Id 上报三个不同事件时，三者互不吞并（幂等粒度是
 *   「一次事件」而不是「一次请求里的所有事件」）。DB 侧唯一键
 *   (scope, request_id) 是并发竞态下的最后一道闸。
 *   requestId 为空时不启用幂等 —— 与 `idempotency.ts` 既有语义一致，
 *   MySQL 唯一索引允许多个 NULL，不会误判重复。
 *
 * 🔴 不写 change_log
 *   埋点不是客户端可见的业务变更，写同步游标只会制造假信号
 *   （与邀请码懒生成同口径），故直接 `tx.db.insert`，不经 commitWrite。
 */

import type { DomainContext } from '../domain-context.js';
import { idempotencyKey } from '../../common/db/write-path.js';

export type PosterEventType = 'poster_generated' | 'poster_saved' | 'poster_shared';

export interface ReportPosterEventCommand {
  /** 取自 access token，绝不采信请求体 */
  userId: bigint;
  tripId: bigint;
  eventType: PosterEventType;
  platform?: 'weapp' | 'h5';
  channel?: 'wechat' | 'system';
  itemCount?: number;
  titleLength?: number;
  /** 来自 X-Request-Id；undefined = 不启用幂等 */
  requestId?: string;
}

export interface ReportPosterEventResult {
  /** 是否真正落库 */
  recorded: boolean;
  /** 是否命中幂等（同一 requestId 重复上报） */
  duplicate: boolean;
}

/** Prisma 委托名（小驼峰），不是物理表名 `poster_event` */
const POSTER_EVENT_MODEL = 'posterEvent';

interface BucketEdge {
  max: number;
  label: string;
}

/** 条目数分档；与迁移注释、数据侧口径一致，列宽 VarChar(16) 足够 */
const ITEM_COUNT_BUCKETS: readonly BucketEdge[] = [
  { max: 0, label: '0' },
  { max: 5, label: '1-5' },
  { max: 15, label: '6-15' },
  { max: Number.POSITIVE_INFINITY, label: '16+' },
];

/** 标题长度分档；0 = 使用默认标题（空值回退 trip.title） */
const TITLE_LENGTH_BUCKETS: readonly BucketEdge[] = [
  { max: 0, label: '0' },
  { max: 10, label: '1-10' },
  { max: 20, label: '11-20' },
  { max: 40, label: '21-40' },
  { max: Number.POSITIVE_INFINITY, label: '41+' },
];

/** 精确值 → 区间标签；只在本进程内使用，精确值绝不落库 */
function bucketOf(value: number | undefined, edges: readonly BucketEdge[]): string | null {
  if (value === undefined) return null;
  for (const edge of edges) {
    if (value <= edge.max) return edge.label;
  }
  return edges[edges.length - 1]?.label ?? null;
}

export class AnalyticsService {
  constructor(private readonly o: { ctx: DomainContext }) {}

  /**
   * 上报一条事件。永不抛异常 —— 详见文件头「失败静默」。
   */
  async report(cmd: ReportPosterEventCommand): Promise<ReportPosterEventResult> {
    const scope = idempotencyKey('POST', `/analytics/poster-events/${cmd.eventType}`, cmd.userId);

    try {
      return await this.o.ctx.tx(async (tx) => {
        // 轻量归属校验：埋点不读任何业务数据、userId 取自 token，
        // 水平越权风险面很小；但仍要保证事件挂在一个真实存在的行程上，
        // 否则统计口径会被任意数字污染。不做成员级鉴权是为了避免
        // trip_member 数据不完整时把合法埋点误丢（埋点失败静默，丢了难查）。
        const trip = await tx.db.findUnique('trip', { id: cmd.tripId, deletedAt: null });
        if (trip === null) return { recorded: false, duplicate: false };

        if (cmd.requestId !== undefined) {
          const hit = await tx.db.findUnique(POSTER_EVENT_MODEL, {
            scope,
            requestId: cmd.requestId,
          });
          if (hit !== null) return { recorded: false, duplicate: true };
        }

        await tx.db.insert(POSTER_EVENT_MODEL, {
          id: tx.write.nextId(),
          eventType: cmd.eventType,
          userId: cmd.userId,
          tripId: cmd.tripId,
          // 按事件类型裁剪：派发单 §3 三事件各有自己的关键字段，
          // 前端多传的字段不落库，避免统计口径被混填污染。
          platform: cmd.eventType === 'poster_saved' ? (cmd.platform ?? null) : null,
          channel: cmd.eventType === 'poster_shared' ? (cmd.channel ?? null) : null,
          itemCountBucket:
            cmd.eventType === 'poster_generated'
              ? bucketOf(cmd.itemCount, ITEM_COUNT_BUCKETS)
              : null,
          titleLengthBucket:
            cmd.eventType === 'poster_generated'
              ? bucketOf(cmd.titleLength, TITLE_LENGTH_BUCKETS)
              : null,
          scope,
          // null 时 MySQL 唯一索引允许重复 → 天然的「不启用幂等」
          requestId: cmd.requestId ?? null,
          createdAt: await tx.db.dbNow(),
        });

        return { recorded: true, duplicate: false };
      });
    } catch {
      // 缺表 / 唯一键竞态 / 事务异常一律静默。埋点丢了可以补，
      // 分享流程被打断是用户可见事故。
      return { recorded: false, duplicate: false };
    }
  }
}
