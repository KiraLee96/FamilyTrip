/**
 * analytics 域 · Zod schema（长图分享埋点 · D-2026-11-19-01 P2-2）
 */

import { z } from 'zod';

const idInput = z
  .union([z.string(), z.number()])
  .transform((v) => String(v))
  .refine((s) => /^\d+$/.test(s), { message: 'ID 必须为正整数字符串' });

/**
 * 长图分享事件上报。
 *
 * 🔴 隐私红线（派发单 §3）：
 *   · 后端**不接收**封面标题正文 —— schema 里就没有该字段，前端多传也会被 Zod strip 掉；
 *   · `titleLength` 仅是可选的数字（标题字符数），service 归一为分档后落库，
 *     库里只有 `title_length_bucket`，没有精确长度、更没有正文；
 *   · `itemCount` 同理归一为分档。
 *
 * 幂等：请求头 X-Request-Id（dispatcher 已透传到 ctx.requestId），
 *      缺失则不启用幂等 —— 与 idempotency.ts 既有语义一致。
 */
export const reportPosterEventSchema = z.object({
  eventType: z.enum(['poster_generated', 'poster_saved', 'poster_shared']),
  tripId: idInput,
  /** 平台（poster_saved 用）：weapp / h5 */
  platform: z.enum(['weapp', 'h5']).optional(),
  /** 渠道（poster_shared 用）：wechat / system */
  channel: z.enum(['wechat', 'system']).optional(),
  /** 条目数（poster_generated 用）；非负整数，上限 10000 防误传 */
  itemCount: z.coerce.number().int().min(0).max(10000).optional(),
  /** 标题字符数（poster_generated 用）；只用于分档，绝不传正文 */
  titleLength: z.coerce.number().int().min(0).max(1000).optional(),
});

export type ReportPosterEventInput = z.infer<typeof reportPosterEventSchema>;
