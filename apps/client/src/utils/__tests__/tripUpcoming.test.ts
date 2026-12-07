/**
 * 「即将出行」判定单测（反馈：已有行程但即将出行无数据）
 * ============================================================================
 * 🔴 核心回归：`POST /trips` 建的行程状态恒为 DRAFT（服务端 create 写死），
 *    若「即将出行」只认 PLANNED / ONGOING，用户明明有未来行程也只会看到空状态。
 *    这里锁住「带未来日期的 DRAFT 必须算即将出行」，并覆盖过期 / 无日期 /
 *    已结束 / 已取消等边界，避免以后把口径收窄回去。
 *
 * 日期一律相对「今天」构造，不写死具体年月日，测试不会随时间过期。
 */

import { describe, expect, it } from 'vitest';

import { tripIsUpcoming } from '../constants';

/** 今天前后 N 天的 YYYY-MM-DD（与 todayYmd 同口径：本地时区） */
function ymdOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

describe('tripIsUpcoming 状态与日期组合', () => {
  it('带未来日期的 DRAFT 算即将出行（本次反馈的根因）', () => {
    expect(
      tripIsUpcoming({
        status: 'DRAFT',
        startDate: ymdOffset(30),
        endDate: ymdOffset(35),
      }),
    ).toBe(true);
  });

  it('只填出发日、且在未来的 DRAFT 也算即将出行', () => {
    expect(tripIsUpcoming({ status: 'DRAFT', startDate: ymdOffset(10) })).toBe(true);
  });

  it('结束日就是今天的行程仍算即将出行（出行当天不算结束）', () => {
    expect(
      tripIsUpcoming({ status: 'DRAFT', startDate: ymdOffset(-1), endDate: ymdOffset(0) }),
    ).toBe(true);
  });

  it('结束日已过的 DRAFT 不再算即将出行', () => {
    expect(
      tripIsUpcoming({ status: 'DRAFT', startDate: ymdOffset(-10), endDate: ymdOffset(-2) }),
    ).toBe(false);
  });

  it('只填出发日且已过，也判为结束（不能一直挂在即将出行）', () => {
    expect(tripIsUpcoming({ status: 'DRAFT', startDate: ymdOffset(-2) })).toBe(false);
  });

  it('没有日期的 DRAFT 不进即将出行（留给下方「更早的行程」）', () => {
    expect(tripIsUpcoming({ status: 'DRAFT' })).toBe(false);
  });

  it('没有日期的 PLANNED / ONGOING 仍算即将出行（状态本身表达已安排）', () => {
    expect(tripIsUpcoming({ status: 'PLANNED' })).toBe(true);
    expect(tripIsUpcoming({ status: 'ONGOING' })).toBe(true);
  });

  it('过期的 PLANNED 不再算即将出行', () => {
    expect(
      tripIsUpcoming({ status: 'PLANNED', startDate: ymdOffset(-10), endDate: ymdOffset(-3) }),
    ).toBe(false);
  });

  it('FINISHED / CANCELLED 即使日期在未来也不算即将出行', () => {
    expect(
      tripIsUpcoming({ status: 'FINISHED', startDate: ymdOffset(3), endDate: ymdOffset(5) }),
    ).toBe(false);
    expect(
      tripIsUpcoming({ status: 'CANCELLED', startDate: ymdOffset(3), endDate: ymdOffset(5) }),
    ).toBe(false);
  });
});
