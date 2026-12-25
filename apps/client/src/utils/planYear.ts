/**
 * 年度规划 · 行程跨年/跨月归属与节假日文案（纯函数，零 React/Taro 依赖）
 * ============================================================================
 * 用例 C-03 / C-05：
 *   · 跨年行程（如 2026-12-30 至 2027-01-03）在所涉年份各出现 1 次，
 *     年内去重计数，在 2026 年点亮 12 月、在 2027 年点亮 1 月；
 *   · 跨月行程（如 2026-09-30 至 2026-10-05）点亮所有跨越月份；
 *   · 单边日期按该有效日期所在年月归属；无日期不归入任何年份与月份。
 */

import type { Trip } from '../api/types';

export type TripDateInput = Pick<Trip, 'startDate' | 'endDate'>;

interface YearMonthDay {
  y: number;
  m: number;
  d: number;
}

interface YearMonthSpan {
  startY: number;
  startM: number;
  endY: number;
  endM: number;
}

const MAX_SPAN_YEARS = 50;

/** 解析 YYYY-MM-DD（允许后接时间部分），不合法返回 null */
function parseDateParts(raw?: string | null): YearMonthDay | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(s);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (!Number.isInteger(y) || y <= 0 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

function compareDateParts(a: YearMonthDay, b: YearMonthDay): number {
  if (a.y !== b.y) return a.y - b.y;
  if (a.m !== b.m) return a.m - b.m;
  return a.d - b.d;
}

/** 归一化行程起止年月区间；无有效日期或起止倒置时返回 null */
function normalizeTripSpan(trip: TripDateInput): YearMonthSpan | null {
  const start = parseDateParts(trip.startDate);
  const end = parseDateParts(trip.endDate);
  if (!start && !end) return null;
  if (start && !end) {
    return { startY: start.y, startM: start.m, endY: start.y, endM: start.m };
  }
  if (!start && end) {
    return { startY: end.y, startM: end.m, endY: end.y, endM: end.m };
  }
  if (!start || !end) return null;
  if (compareDateParts(start, end) > 0) return null;
  if (end.y - start.y > MAX_SPAN_YEARS) {
    return {
      startY: start.y,
      startM: start.m,
      endY: start.y + MAX_SPAN_YEARS,
      endM: 12,
    };
  }
  return { startY: start.y, startM: start.m, endY: end.y, endM: end.m };
}

/** 返回行程跨越的所有年份数组（升序；单边日期按该日期算；无日期返回 []） */
export function tripYears(trip: TripDateInput): number[] {
  const span = normalizeTripSpan(trip);
  if (!span) return [];
  const years: number[] = [];
  for (let y = span.startY; y <= span.endY; y += 1) {
    years.push(y);
  }
  return years;
}

/** 返回行程在指定年份中跨越的所有月份数组（1~12 升序） */
export function tripMonthsInYear(trip: TripDateInput, year: number): number[] {
  if (!Number.isInteger(year)) return [];
  const span = normalizeTripSpan(trip);
  if (!span || year < span.startY || year > span.endY) return [];
  const fromMonth = year === span.startY ? span.startM : 1;
  const toMonth = year === span.endY ? span.endM : 12;
  const months: number[] = [];
  for (let m = fromMonth; m <= toMonth; m += 1) {
    months.push(m);
  }
  return months;
}

/** 返回当年涉及的去重行程列表（跨年行程在所涉年份各出现 1 次，年内不重复计数） */
export function tripsInYear<T extends Pick<Trip, 'id' | 'startDate' | 'endDate'>>(
  trips: readonly T[],
  year: number,
): T[] {
  if (!Number.isInteger(year)) return [];
  const result: T[] = [];
  const seen = new Set<string>();
  for (const trip of trips) {
    if (seen.has(trip.id)) continue;
    if (tripMonthsInYear(trip, year).length > 0) {
      seen.add(trip.id);
      result.push(trip);
    }
  }
  return result;
}

/** 返回该年该月涉及的去重行程列表 */
export function tripsInMonth<T extends Pick<Trip, 'id' | 'startDate' | 'endDate'>>(
  trips: readonly T[],
  year: number,
  month: number,
): T[] {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return [];
  const result: T[] = [];
  const seen = new Set<string>();
  for (const trip of trips) {
    if (seen.has(trip.id)) continue;
    if (tripMonthsInYear(trip, year).includes(month)) {
      seen.add(trip.id);
      result.push(trip);
    }
  }
  return result;
}

/** 格式化法定节假日口语区间（如「10月1日–7日」、单日「6月9日」、跨月「1月28日–2月5日」） */
export function formatHolidaySpan(from: string, to: string): string {
  const s = parseDateParts(from);
  const e = parseDateParts(to);
  if (!s && !e) return '';
  if (!s && e) return `${e.m}月${e.d}日`;
  if (s && !e) return `${s.m}月${s.d}日`;
  if (!s || !e) return '';
  if (s.y === e.y && s.m === e.m && s.d === e.d) {
    return `${s.m}月${s.d}日`;
  }
  if (s.y === e.y && s.m === e.m) {
    return `${s.m}月${s.d}日–${e.d}日`;
  }
  if (s.y === e.y) {
    return `${s.m}月${s.d}日–${e.m}月${e.d}日`;
  }
  return `${s.y}年${s.m}月${s.d}日–${e.y}年${e.m}月${e.d}日`;
}

/** 月格小徽标文案：单节写全名（如「国庆节」），多节合并简化（如「中秋·国庆」） */
export function formatMonthHolidayBadge(holidays: ReadonlyArray<{ name: string }>): string {
  if (holidays.length === 0) return '';
  if (holidays.length === 1) return holidays[0]?.name ?? '';
  return holidays.map((h) => h.name.replace(/节$/, '')).join('·');
}
