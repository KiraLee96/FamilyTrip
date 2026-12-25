/**
 * 穿搭天数编解码与按天分组（纯函数，不依赖 Taro）
 * ============================================================================
 * 后端 `outfit` 表当前没有独立的「第几天」列，仅持久化 `name` 与 `note`。
 * 为了在不改数据库表结构的前提下支持「按天安排穿搭」：
 *   · 写入后端 `note` 时，将天数标签编码进文本，如 `[第2天]` 或 `[2026-10-02]`；
 *   · 从后端 `note` 读取时，还原为 `{ dayIndex, dayDate, dayLabel, note }`；
 *   · 无天数标签的普通备注原样保留，兼容历史与外部写入数据。
 */

import { shortDate, tripDayNo, tripDays } from './dateRange';

export interface DecodedOutfitNote {
  dayIndex?: number;
  dayDate?: string;
  dayLabel?: string;
  note?: string;
}

export interface TripDayOption {
  dayIndex: number;
  date?: string;
  label: string;
  shortLabel: string;
}

export interface OutfitDayGroup<T> {
  key: string;
  dayIndex: number | null;
  date?: string;
  dateLabel?: string;
  title: string;
  outfits: T[];
}

/** 匹配行首天数/日期标签：[第2天]、[第 2 天]、[2026-10-02]、[第2天 2026-10-02] */
const PREFIX_DAY_RE =
  /^\s*(?:\[第\s*(\d+)\s*天(?:\s*[·•\s]\s*(\d{4}-\d{2}-\d{2}))?\]|\[\s*(\d{4}-\d{2}-\d{2})\s*\])(?:\s*\r?\n+|\s+)?/;

/** 匹配行尾天数/日期标签（兼容与 wishTags 一致的尾行写法） */
const SUFFIX_DAY_RE =
  /(?:^|\r?\n|\s+)(?:\[第\s*(\d+)\s*天(?:\s*[·•\s]\s*(\d{4}-\d{2}-\d{2}))?\]|\[\s*(\d{4}-\d{2}-\d{2})\s*\])\s*$/;

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TRIP_DAY_OPTIONS = 60;
const DEFAULT_DAY_OPTIONS = 7;

/** 校验并格式化 YYYY-MM-DD + 偏移天数 */
export function addDaysYmd(startDate?: string | null, offsetDays = 0): string | undefined {
  const start = typeof startDate === 'string' ? startDate.trim() : '';
  if (!YMD_RE.test(start)) return undefined;
  const base = Date.parse(`${start}T00:00:00Z`);
  if (Number.isNaN(base)) return undefined;
  const d = new Date(base + offsetDays * 86_400_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseMatchedMarker(
  dayNumStr: string | undefined,
  inlineDateStr: string | undefined,
  onlyDateStr: string | undefined,
  tripStartDate?: string | null,
): { dayIndex?: number; dayDate?: string; dayLabel?: string } {
  const rawIndex = dayNumStr !== undefined ? Number(dayNumStr) : undefined;
  let dayIndex =
    rawIndex !== undefined && Number.isInteger(rawIndex) && rawIndex >= 1 ? rawIndex : undefined;

  const rawDate = inlineDateStr ?? onlyDateStr;
  const dayDate = rawDate !== undefined && YMD_RE.test(rawDate) ? rawDate : undefined;

  if (dayIndex === undefined && dayDate !== undefined) {
    const derived = tripDayNo(dayDate, tripStartDate);
    if (derived !== null) dayIndex = derived;
  }

  const dayLabel = dayIndex !== undefined ? `第 ${dayIndex} 天` : dayDate;
  return {
    ...(dayIndex !== undefined ? { dayIndex } : {}),
    ...(dayDate !== undefined ? { dayDate } : {}),
    ...(dayLabel !== undefined ? { dayLabel } : {}),
  };
}

/**
 * 从后端 `note` 拆解出天数信息与纯备注 `note`。
 * 支持前缀 `[第2天]\n备注`、单行 `[第2天] 备注`、日期 `[2026-10-02]` 及尾行写法；
 * 无天数标签时原样返回 trim 后的 `note`。
 */
export function decodeOutfitNote(
  rawNote?: string | null,
  tripStartDate?: string | null,
): DecodedOutfitNote {
  if (rawNote === null || rawNote === undefined) return {};
  const text = rawNote.trim();
  if (text === '') return {};

  const prefixMatch = PREFIX_DAY_RE.exec(text);
  if (prefixMatch) {
    const marker = parseMatchedMarker(
      prefixMatch[1],
      prefixMatch[2],
      prefixMatch[3],
      tripStartDate,
    );
    const rest = text.slice(prefixMatch[0].length).trim();
    return {
      ...marker,
      ...(rest !== '' ? { note: rest } : {}),
    };
  }

  const suffixMatch = SUFFIX_DAY_RE.exec(text);
  if (suffixMatch) {
    const marker = parseMatchedMarker(
      suffixMatch[1],
      suffixMatch[2],
      suffixMatch[3],
      tripStartDate,
    );
    const before = text.slice(0, suffixMatch.index).trim();
    return {
      ...marker,
      ...(before !== '' ? { note: before } : {}),
    };
  }

  return { note: text };
}

/**
 * 将天数标签与纯备注编码为后端 `note` 文本。
 * 优先按 `dayIndex` 编码为 `[第N天]`；若仅有 `dayDate` 则编码为 `[YYYY-MM-DD]`。
 * 两者与备注皆空时返回 `undefined`（用于后端传 null 清空）。
 */
export function encodeOutfitNote(input: {
  dayIndex?: number | null;
  dayDate?: string | null;
  note?: string | null;
}): string | undefined {
  // 先剥离可能残留的旧天数标签，避免重复叠加
  const stripped = decodeOutfitNote(input.note).note ?? '';
  const dayIndex =
    typeof input.dayIndex === 'number' && Number.isInteger(input.dayIndex) && input.dayIndex >= 1
      ? input.dayIndex
      : undefined;
  const rawDate = typeof input.dayDate === 'string' ? input.dayDate.trim() : '';
  const dayDate = YMD_RE.test(rawDate) ? rawDate : undefined;

  let marker = '';
  if (dayIndex !== undefined) {
    marker = `[第${dayIndex}天]`;
  } else if (dayDate !== undefined) {
    marker = `[${dayDate}]`;
  }

  if (marker === '') {
    return stripped !== '' ? stripped : undefined;
  }
  return stripped !== '' ? `${marker}\n${stripped}` : marker;
}

/**
 * 结合行程起止日期生成可选「第几天」列表。
 * 有起止日期时按真实天数（最多 60 天）列出并附带短日期；无日期时默认提供第 1~7 天。
 */
export function buildTripDayOptions(
  trip?: { startDate?: string | null; endDate?: string | null },
  extraMaxDay = 0,
): TripDayOption[] {
  const days = trip ? tripDays({ startDate: trip.startDate, endDate: trip.endDate } as never) : 0;
  const baseCount = days > 0 ? Math.min(days, MAX_TRIP_DAY_OPTIONS) : DEFAULT_DAY_OPTIONS;
  const count = Math.max(baseCount, extraMaxDay);

  const options: TripDayOption[] = [];
  for (let d = 1; d <= count; d += 1) {
    const date = addDaysYmd(trip?.startDate, d - 1);
    const shortLabel = `第 ${d} 天`;
    const label = date !== undefined ? `${shortLabel} · ${shortDate(date)}` : shortLabel;
    options.push({
      dayIndex: d,
      ...(date !== undefined ? { date } : {}),
      label,
      shortLabel,
    });
  }
  return options;
}

/**
 * 将穿搭方案按「第 1 天 / 第 2 天 / … / 未指定天数」分组排序。
 */
export function groupOutfitsByDay<T extends { dayIndex?: number; dayDate?: string }>(
  outfits: readonly T[],
  trip?: { startDate?: string | null; endDate?: string | null },
): Array<OutfitDayGroup<T>> {
  const numbered = new Map<number, T[]>();
  const unassigned: T[] = [];

  for (const outfit of outfits) {
    let day =
      outfit.dayIndex !== undefined && Number.isInteger(outfit.dayIndex) && outfit.dayIndex >= 1
        ? outfit.dayIndex
        : undefined;

    if (day === undefined && outfit.dayDate !== undefined && trip?.startDate) {
      const derived = tripDayNo(outfit.dayDate, trip.startDate);
      if (derived !== null) day = derived;
    }

    if (day !== undefined) {
      const bucket = numbered.get(day);
      if (bucket) bucket.push(outfit);
      else numbered.set(day, [outfit]);
    } else {
      unassigned.push(outfit);
    }
  }

  const groups: Array<OutfitDayGroup<T>> = [...numbered.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([dayIndex, rows]) => {
      const date =
        addDaysYmd(trip?.startDate, dayIndex - 1) ??
        rows.find((r) => r.dayDate !== undefined)?.dayDate;
      const dateLabel = date !== undefined ? shortDate(date) : undefined;
      return {
        key: `day-${dayIndex}`,
        dayIndex,
        ...(date !== undefined ? { date } : {}),
        ...(dateLabel !== undefined ? { dateLabel } : {}),
        title: `第 ${dayIndex} 天`,
        outfits: rows,
      };
    });

  if (unassigned.length > 0) {
    groups.push({
      key: 'unassigned',
      dayIndex: null,
      title: '未指定天数',
      outfits: unassigned,
    });
  }

  return groups;
}
