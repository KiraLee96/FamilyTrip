/**
 * analytics 域 · controller（薄层 · D-2026-11-19-01 P2-2）
 */

import type { RouteSpec } from '../../common/middleware/dispatcher.js';
import type { DomainContext } from '../domain-context.js';
import { AnalyticsService } from './analytics.service.js';
import { reportPosterEventSchema, type ReportPosterEventInput } from './analytics.schema.js';

export interface AnalyticsDomainOptions {
  ctx: DomainContext;
}

export interface AnalyticsDomain {
  routes: RouteSpec<never, unknown>[];
  service: AnalyticsService;
}

export function createAnalyticsDomain(o: AnalyticsDomainOptions): AnalyticsDomain {
  const service = new AnalyticsService({ ctx: o.ctx });

  const routes: RouteSpec<never, unknown>[] = [
    {
      method: 'POST',
      path: '/analytics/poster-events',
      /**
       * 🔴 复用矩阵里既有的 `user × WRITE`（PRIVATE），不新增 ResourceType。
       *    权限矩阵是 15 资源 × 3 模式的启动期 78 格断言，加一格就要同步改
       *    矩阵与全部断言，收益为零（埋点不读业务数据）。
       *    `idParam: '__none__'` 让链第 5 段跳过 withOwner —— 与
       *    `/subscriptions` 同款写法；userId 一律取自 token。
       */
      auth: { public: false, resourceType: 'user', mode: 'WRITE' },
      idParam: '__none__',
      // 非法事件名 / 平台 / 渠道在这里被 422 拒绝（「拒绝」不等于「失败静默」：
      // 静默只针对落库失败，不针对调用方传错参数）
      schema: reportPosterEventSchema as never,
      handler: async (ctx, input) => {
        const b = input as ReportPosterEventInput;
        // X-Request-Id 由 dispatcher 透传到 ctx.requestId。超长值不启用幂等
        // （poster_event.request_id 是 VarChar(64)，截断反而会制造碰撞）。
        const raw = ctx.requestId?.trim();
        const requestId = raw !== undefined && raw !== '' && raw.length <= 64 ? raw : undefined;

        const result = await service.report({
          userId: ctx.userId!,
          tripId: BigInt(b.tripId),
          eventType: b.eventType,
          ...(b.platform !== undefined ? { platform: b.platform } : {}),
          ...(b.channel !== undefined ? { channel: b.channel } : {}),
          ...(b.itemCount !== undefined ? { itemCount: b.itemCount } : {}),
          ...(b.titleLength !== undefined ? { titleLength: b.titleLength } : {}),
          ...(requestId !== undefined ? { requestId } : {}),
        });
        // 无论 recorded 为何都回 200：埋点失败静默，不打断分享流程。
        return { data: result };
      },
    },
  ];

  return { routes, service };
}
