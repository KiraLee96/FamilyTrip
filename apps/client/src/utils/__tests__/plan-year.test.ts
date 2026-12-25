import { describe, expect, it } from 'vitest';

import type { Trip } from '../../api/types';
import {
  formatHolidaySpan,
  formatMonthHolidayBadge,
  tripMonthsInYear,
  tripYears,
  tripsInMonth,
  tripsInYear,
} from '../planYear';

function makeTrip(overrides: Partial<Trip> & { id: string; title: string }): Trip {
  return {
    familyId: 'fam-1',
    status: 'PLANNED',
    version: 1,
    ...overrides,
  };
}

describe('planYear · 年度规划跨年与跨月归属（C-03 / C-05）', () => {
  it('tripYears：覆盖同年、跨年、跨多年、单边日期、无日期与异常倒置日期', () => {
    expect(tripYears({ startDate: '2026-10-01', endDate: '2026-10-07' })).toEqual([2026]);
    expect(tripYears({ startDate: '2026-12-30', endDate: '2027-01-03' })).toEqual([2026, 2027]);
    expect(tripYears({ startDate: '2025-12-28', endDate: '2027-01-03' })).toEqual([
      2025, 2026, 2027,
    ]);

    // 单边日期按有效日期算
    expect(tripYears({ startDate: '2026-05-01', endDate: null })).toEqual([2026]);
    expect(tripYears({ startDate: undefined, endDate: '2027-02-10' })).toEqual([2027]);

    // 无日期 / 空串 / 非法格式 / 起止倒置
    expect(tripYears({ startDate: null, endDate: null })).toEqual([]);
    expect(tripYears({ startDate: '', endDate: '  ' })).toEqual([]);
    expect(tripYears({ startDate: '2026-13-01', endDate: null })).toEqual([]);
    expect(tripYears({ startDate: '2027-01-05', endDate: '2026-12-30' })).toEqual([]);
  });

  it('tripMonthsInYear：覆盖跨月、跨年、跨整年、单边日期与无关年份', () => {
    // 跨月行程：2026-09-30 至 2026-10-05
    const crossMonth = { startDate: '2026-09-30', endDate: '2026-10-05' };
    expect(tripMonthsInYear(crossMonth, 2026)).toEqual([9, 10]);
    expect(tripMonthsInYear(crossMonth, 2027)).toEqual([]);

    // 跨年行程：2026-12-30 至 2027-01-03
    const crossYear = { startDate: '2026-12-30', endDate: '2027-01-03' };
    expect(tripMonthsInYear(crossYear, 2026)).toEqual([12]);
    expect(tripMonthsInYear(crossYear, 2027)).toEqual([1]);
    expect(tripMonthsInYear(crossYear, 2025)).toEqual([]);

    // 跨整年行程：2025-11-20 至 2027-02-05
    const multiYear = { startDate: '2025-11-20', endDate: '2027-02-05' };
    expect(tripMonthsInYear(multiYear, 2025)).toEqual([11, 12]);
    expect(tripMonthsInYear(multiYear, 2026)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(tripMonthsInYear(multiYear, 2027)).toEqual([1, 2]);

    // 单边日期与无日期
    expect(tripMonthsInYear({ startDate: '2026-06-09', endDate: null }, 2026)).toEqual([6]);
    expect(tripMonthsInYear({ startDate: null, endDate: '2026-08-15' }, 2026)).toEqual([8]);
    expect(tripMonthsInYear({ startDate: null, endDate: null }, 2026)).toEqual([]);
  });

  it('tripsInYear：跨年行程在所涉年份各出现 1 次，年统计不重复计数同一行程', () => {
    const tCrossYear = makeTrip({
      id: 't-cross-year',
      title: '元旦跨年游',
      startDate: '2026-12-30',
      endDate: '2027-01-03',
    });
    const tCrossMonth = makeTrip({
      id: 't-cross-month',
      title: '国庆提前出发',
      startDate: '2026-09-30',
      endDate: '2026-10-05',
    });
    const tNoDate = makeTrip({
      id: 't-no-date',
      title: '待定行程',
      startDate: null,
      endDate: null,
    });
    const tSingleEnd = makeTrip({
      id: 't-single-end',
      title: '单边结束日期',
      startDate: null,
      endDate: '2027-05-03',
    });

    // 故意放入一条重复 id 验证去重口径
    const trips = [tCrossYear, tCrossMonth, tCrossMonth, tNoDate, tSingleEnd];

    const y2026 = tripsInYear(trips, 2026);
    expect(y2026.map((t) => t.id)).toEqual(['t-cross-year', 't-cross-month']);

    const y2027 = tripsInYear(trips, 2027);
    expect(y2027.map((t) => t.id)).toEqual(['t-cross-year', 't-single-end']);

    expect(tripsInYear(trips, 2025)).toEqual([]);
  });

  it('tripsInMonth：跨月与跨年行程在所有跨越月份都能命中', () => {
    const tCrossYear = makeTrip({
      id: 't-cross-year',
      title: '元旦跨年游',
      startDate: '2026-12-30',
      endDate: '2027-01-03',
    });
    const tCrossMonth = makeTrip({
      id: 't-cross-month',
      title: '国庆提前出发',
      startDate: '2026-09-30',
      endDate: '2026-10-05',
    });
    const tSingleStart = makeTrip({
      id: 't-single-start',
      title: '单边出发日',
      startDate: '2026-10-15',
      endDate: null,
    });

    const trips = [tCrossYear, tCrossMonth, tSingleStart];

    expect(tripsInMonth(trips, 2026, 9).map((t) => t.id)).toEqual(['t-cross-month']);
    expect(tripsInMonth(trips, 2026, 10).map((t) => t.id)).toEqual([
      't-cross-month',
      't-single-start',
    ]);
    expect(tripsInMonth(trips, 2026, 12).map((t) => t.id)).toEqual(['t-cross-year']);
    expect(tripsInMonth(trips, 2027, 1).map((t) => t.id)).toEqual(['t-cross-year']);
    expect(tripsInMonth(trips, 2026, 11)).toEqual([]);
    expect(tripsInMonth(trips, 2027, 2)).toEqual([]);
    expect(tripsInMonth(trips, 2026, 0)).toEqual([]);
    expect(tripsInMonth(trips, 2026, 13)).toEqual([]);
  });

  it('节假日口语文案与月格徽标格式化正确', () => {
    expect(formatHolidaySpan('2026-10-01', '2026-10-07')).toBe('10月1日–7日');
    expect(formatHolidaySpan('2027-06-09', '2027-06-09')).toBe('6月9日');
    expect(formatHolidaySpan('2026-01-28', '2026-02-05')).toBe('1月28日–2月5日');
    expect(formatHolidaySpan('2026-12-31', '2027-01-02')).toBe('2026年12月31日–2027年1月2日');

    expect(formatMonthHolidayBadge([])).toBe('');
    expect(formatMonthHolidayBadge([{ name: '国庆节' }])).toBe('国庆节');
    expect(formatMonthHolidayBadge([{ name: '中秋节' }, { name: '国庆节' }])).toBe('中秋·国庆');
  });
});
