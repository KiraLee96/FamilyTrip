import { describe, expect, it } from 'vitest';

import {
  addMinutesToClock,
  buildTripDayOptions,
  formatDurationLabel,
  isEndTimeInvalid,
} from '../itineraryForm';

describe('buildTripDayOptions', () => {
  it('展开行程起止日期并标注第几天', () => {
    const opts = buildTripDayOptions({
      startDate: '2026-10-01',
      endDate: '2026-10-03',
    });
    expect(opts).toEqual([
      { date: '2026-10-01', dayLabel: '第1天', shortLabel: '10/01' },
      { date: '2026-10-02', dayLabel: '第2天', shortLabel: '10/02' },
      { date: '2026-10-03', dayLabel: '第3天', shortLabel: '10/03' },
    ]);
  });

  it('合并已有安排和当前选中日期并升序去重', () => {
    const opts = buildTripDayOptions({
      startDate: '2026-10-01',
      endDate: '2026-10-02',
      existingDates: ['2026-10-04'],
      selectedDate: '2026-10-02',
    });
    expect(opts.map((o) => `${o.dayLabel}:${o.date}`)).toEqual([
      '第1天:2026-10-01',
      '第2天:2026-10-02',
      '第4天:2026-10-04',
    ]);
  });

  it('超长行程最多展开 31 天防止胶囊过多', () => {
    const opts = buildTripDayOptions({
      startDate: '2026-01-01',
      endDate: '2026-03-31',
    });
    expect(opts).toHaveLength(31);
  });
});

describe('时间与时长计算', () => {
  it('在开始时间上增加分钟并钳制在 23:59 内', () => {
    expect(addMinutesToClock('09:00', 30)).toBe('09:30');
    expect(addMinutesToClock('09:30', 90)).toBe('11:00');
    expect(addMinutesToClock('23:00', 120)).toBe('23:59');
  });

  it('格式化时长文案', () => {
    expect(formatDurationLabel('09:00', '09:30')).toBe('30分钟');
    expect(formatDurationLabel('09:00', '11:00')).toBe('2小时');
    expect(formatDurationLabel('09:00', '10:30')).toBe('1小时30分');
    expect(formatDurationLabel('09:00', '')).toBe('');
    expect(formatDurationLabel('10:00', '09:00')).toBe('');
  });

  it('校验结束时间早于或等于开始时间', () => {
    expect(isEndTimeInvalid('09:00', '')).toBe(false);
    expect(isEndTimeInvalid('09:00', '10:00')).toBe(false);
    expect(isEndTimeInvalid('09:00', '09:00')).toBe(true);
    expect(isEndTimeInvalid('10:00', '09:30')).toBe(true);
  });
});
