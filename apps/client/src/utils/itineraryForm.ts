/**
 * 安排添加 / 编辑表单的纯函数工具（不依赖 Taro，可直接单测）
 * ============================================================================
 * 集中处理：
 *   1. 行程日期快捷胶囊列表（第1天 10/01、第2天 10/02…），免去每次翻原生日期滚轮；
 *   2. 常用开始时段（上午/中午/下午/晚上）与快捷时长（+30分/+1小时/+2小时）计算；
 *   3. 开始/结束时间比较与时长文案；
 *   4. 场景快捷模板与正文块口语化标签（面向家庭长辈，无技术词）。
 */

import type { ItineraryBlock, TransportMode } from '../api/types';
import { shortDate, tripDayNo } from './dateRange';

/** 行程日期快捷选项 */
export interface TripDayOption {
  /** YYYY-MM-DD */
  date: string;
  /** 如「第1天」；不在行程区间内或无起始日时为「其他」或月日 */
  dayLabel: string;
  /** 如「10/01」 */
  shortLabel: string;
}

/** 常用开始时段快捷项 */
export interface TimePreset {
  label: string;
  time: string;
}

export const TIME_PRESETS: readonly TimePreset[] = [
  { label: '上午', time: '09:00' },
  { label: '中午', time: '12:00' },
  { label: '下午', time: '14:00' },
  { label: '傍晚', time: '17:30' },
  { label: '晚上', time: '19:30' },
];

/** 快捷时长选项（分钟） */
export interface DurationPreset {
  label: string;
  minutes: number;
}

export const DURATION_PRESETS: readonly DurationPreset[] = [
  { label: '30分钟', minutes: 30 },
  { label: '1小时', minutes: 60 },
  { label: '2小时', minutes: 120 },
  { label: '3小时', minutes: 180 },
];

/** 常见安排类型快捷辅助（只帮助快速填提示/默认时长/交通，不引入新后端字段） */
export interface QuickScene {
  id: string;
  label: string;
  placeholder: string;
  defaultDurationMin?: number;
  suggestedTransport?: TransportMode;
}

export const QUICK_SCENES: readonly QuickScene[] = [
  {
    id: 'sight',
    label: '景点游玩',
    placeholder: '如：栈桥看海鸥、崂山一日游',
    defaultDurationMin: 120,
  },
  {
    id: 'food',
    label: '吃饭聚餐',
    placeholder: '如：中午吃海鲜、夜市小吃',
    defaultDurationMin: 60,
  },
  {
    id: 'hotel',
    label: '酒店住宿',
    placeholder: '如：酒店办理入住、午休整理',
    defaultDurationMin: 60,
  },
  {
    id: 'transit',
    label: '出发赶路',
    placeholder: '如：高铁前往青岛、去机场',
    defaultDurationMin: 90,
    suggestedTransport: 'TRAIN',
  },
  {
    id: 'free',
    label: '自由活动',
    placeholder: '如：海边散步、逛街买伴手礼',
    defaultDurationMin: 60,
  },
];

/** 正文块面向家庭用户的口语化名称与输入提示 */
export const BLOCK_META: Record<ItineraryBlock['type'], { label: string; placeholder: string }> = {
  text: { label: '文字说明', placeholder: '补充详细安排或攻略说明' },
  quote: { label: '重点提醒', placeholder: '如：带身份证、提前 30 分钟检票、注意防晒' },
  code: { label: '车次/地址', placeholder: '方便核对的航班号、车次、取票码或门牌地址' },
  link: { label: '参考链接', placeholder: '链接名称，如：景区购票入口' },
  image: { label: '照片', placeholder: '照片说明（选填）' },
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^(\d{1,2}):(\d{2})$/;

/** YYYY-MM-DD 按 UTC 加减天数 */
function shiftIsoDate(iso: string, deltaDays: number): string {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(ms)) return iso;
  const d = new Date(ms + deltaDays * 86_400_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 生成行程每一天的快捷选择胶囊。
 * - 若有合法的 startDate 与 endDate（且跨度 <= 31 天），展开整个区间；
 * - 同时合并已有安排的日期与当前选中的日期，保证编辑态或跨出行程范围的日期也能高亮看到；
 * - 按日期升序去重。
 */
export function buildTripDayOptions(params: {
  startDate?: string;
  endDate?: string;
  existingDates?: string[];
  selectedDate?: string;
}): TripDayOption[] {
  const { startDate, endDate, existingDates = [], selectedDate } = params;
  const set = new Set<string>();

  if (
    startDate !== undefined &&
    endDate !== undefined &&
    ISO_DATE_RE.test(startDate) &&
    ISO_DATE_RE.test(endDate)
  ) {
    const startMs = Date.parse(`${startDate}T00:00:00Z`);
    const endMs = Date.parse(`${endDate}T00:00:00Z`);
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs) {
      const span = Math.min(31, Math.round((endMs - startMs) / 86_400_000) + 1);
      for (let i = 0; i < span; i += 1) {
        set.add(shiftIsoDate(startDate, i));
      }
    }
  } else if (startDate !== undefined && ISO_DATE_RE.test(startDate)) {
    set.add(startDate);
  }

  for (const d of existingDates) {
    if (ISO_DATE_RE.test(d)) set.add(d);
  }
  if (selectedDate !== undefined && ISO_DATE_RE.test(selectedDate)) {
    set.add(selectedDate);
  }

  return [...set].sort().map((date, idx) => {
    const no = tripDayNo(date, startDate);
    return {
      date,
      dayLabel: no !== null ? `第${no}天` : `第${idx + 1}天`,
      shortLabel: shortDate(date),
    };
  });
}

/** HH:mm → 分钟数（0..1439）；非法返回 null */
export function parseClockMinutes(clock: string): number | null {
  const m = HHMM_RE.exec(clock.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

/** 分钟数 → HH:mm（钳制在当天 00:00 ~ 23:59，避免跨天导致同日 endAt < startAt） */
export function formatClockMinutes(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** 在开始时间基础上加上指定分钟数，返回同一天内的结束时间（最晚 23:59） */
export function addMinutesToClock(startTime: string, deltaMinutes: number): string {
  const base = parseClockMinutes(startTime);
  if (base === null) return startTime;
  return formatClockMinutes(base + deltaMinutes);
}

/**
 * 计算开始到结束的时长文案（如「1小时」「1小时30分」「30分钟」）。
 * 无结束时间或结束时间不晚于开始时间时返回空串。
 */
export function formatDurationLabel(startTime: string, endTime: string): string {
  if (endTime.trim() === '') return '';
  const s = parseClockMinutes(startTime);
  const e = parseClockMinutes(endTime);
  if (s === null || e === null || e <= s) return '';
  const diff = e - s;
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  if (h > 0 && m > 0) return `${h}小时${m}分`;
  if (h > 0) return `${h}小时`;
  return `${m}分钟`;
}

/** 判断结束时间是否早于或等于开始时间（仅在用户设置了结束时间时校验） */
export function isEndTimeInvalid(startTime: string, endTime: string): boolean {
  if (endTime.trim() === '') return false;
  const s = parseClockMinutes(startTime);
  const e = parseClockMinutes(endTime);
  if (s === null || e === null) return false;
  return e <= s;
}
