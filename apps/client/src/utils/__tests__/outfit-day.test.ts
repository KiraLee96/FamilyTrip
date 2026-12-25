/**
 * 穿搭天数编解码、行程天数选项与按天分组 · 单元测试（E-07）
 */

import { describe, expect, it } from 'vitest';

import {
  addDaysYmd,
  buildTripDayOptions,
  decodeOutfitNote,
  encodeOutfitNote,
  groupOutfitsByDay,
} from '../outfitDay';

describe('outfitDay · 天数与备注编解码', () => {
  it('encodeOutfitNote 与 decodeOutfitNote 往返可逆（带天数与备注）', () => {
    const encoded = encodeOutfitNote({ dayIndex: 2, note: '海边风大带薄外套' });
    expect(encoded).toBe('[第2天]\n海边风大带薄外套');

    expect(decodeOutfitNote(encoded)).toEqual({
      dayIndex: 2,
      dayLabel: '第 2 天',
      note: '海边风大带薄外套',
    });
  });

  it('支持仅指定天数、仅普通备注、以及空白输入', () => {
    expect(encodeOutfitNote({ dayIndex: 1 })).toBe('[第1天]');
    expect(decodeOutfitNote('[第1天]')).toEqual({
      dayIndex: 1,
      dayLabel: '第 1 天',
    });

    expect(encodeOutfitNote({ note: '鞋子选防滑运动鞋' })).toBe('鞋子选防滑运动鞋');
    expect(decodeOutfitNote('鞋子选防滑运动鞋')).toEqual({
      note: '鞋子选防滑运动鞋',
    });

    expect(encodeOutfitNote({ note: '   ' })).toBeUndefined();
    expect(decodeOutfitNote(null)).toEqual({});
    expect(decodeOutfitNote('   ')).toEqual({});
  });

  it('兼容空格写法、尾行写法与 [YYYY-MM-DD] 日期标签', () => {
    expect(decodeOutfitNote('[第 3 天] 登山轻便装')).toEqual({
      dayIndex: 3,
      dayLabel: '第 3 天',
      note: '登山轻便装',
    });

    expect(decodeOutfitNote('栈桥散步\n[第2天]')).toEqual({
      dayIndex: 2,
      dayLabel: '第 2 天',
      note: '栈桥散步',
    });

    expect(decodeOutfitNote('[2026-10-02]\n赶海套装', '2026-10-01')).toEqual({
      dayIndex: 2,
      dayDate: '2026-10-02',
      dayLabel: '第 2 天',
      note: '赶海套装',
    });

    expect(encodeOutfitNote({ dayDate: '2026-10-02', note: '海边拍照' })).toBe(
      '[2026-10-02]\n海边拍照',
    );
  });

  it('重新编码时自动剥离 note 残留的旧天数标签，避免叠加', () => {
    expect(encodeOutfitNote({ dayIndex: 4, note: '[第2天]\n换穿长裤' })).toBe('[第4天]\n换穿长裤');
  });
});

describe('outfitDay · 行程天数选项与按天分组', () => {
  it('buildTripDayOptions 结合行程起止日期生成每天选项与短日期', () => {
    expect(addDaysYmd('2026-10-01', 2)).toBe('2026-10-03');

    const options = buildTripDayOptions({ startDate: '2026-10-01', endDate: '2026-10-03' });
    expect(options).toEqual([
      { dayIndex: 1, date: '2026-10-01', label: '第 1 天 · 10/01', shortLabel: '第 1 天' },
      { dayIndex: 2, date: '2026-10-02', label: '第 2 天 · 10/02', shortLabel: '第 2 天' },
      { dayIndex: 3, date: '2026-10-03', label: '第 3 天 · 10/03', shortLabel: '第 3 天' },
    ]);

    const fallback = buildTripDayOptions(undefined);
    expect(fallback).toHaveLength(7);
    expect(fallback[0]).toEqual({ dayIndex: 1, label: '第 1 天', shortLabel: '第 1 天' });
  });

  it('groupOutfitsByDay 按第 1 天 / 第 2 天 / … / 未指定天数分组排序', () => {
    const groups = groupOutfitsByDay(
      [
        { id: 'a', name: '备用外套' },
        { id: 'b', name: '第二天海边装', dayIndex: 2 },
        { id: 'c', name: '第一天高铁装', dayIndex: 1 },
        { id: 'd', name: '第三天爬山装', dayDate: '2026-10-03' },
      ],
      { startDate: '2026-10-01', endDate: '2026-10-04' },
    );

    expect(
      groups.map((g) => ({
        title: g.title,
        dateLabel: g.dateLabel,
        ids: g.outfits.map((o) => o.id),
      })),
    ).toEqual([
      { title: '第 1 天', dateLabel: '10/01', ids: ['c'] },
      { title: '第 2 天', dateLabel: '10/02', ids: ['b'] },
      { title: '第 3 天', dateLabel: '10/03', ids: ['d'] },
      { title: '未指定天数', dateLabel: undefined, ids: ['a'] },
    ]);
  });
});
