/**
 * 「一次录入多条安排」纯函数单测
 * ============================================================================
 * 锁住三件容易回归的事：
 *   ① 草稿 → 接口入参的字段口径必须与单条新增一致（空字段不下发）；
 *   ② 暂存后下一条的默认时间要接得上；
 *   ③ 待保存列表的摘要不能把空结束时间渲染成「09:00-」。
 */

import { describe, expect, it } from 'vitest';

import type { ItineraryBlock } from '../../api/types';
import {
  MAX_BATCH_SLOTS,
  cleanItineraryBlocks,
  draftTimeText,
  draftToCreateInput,
  nextSlotDefaults,
  type ItineraryDraft,
} from '../itineraryBatch';

function draft(over: Partial<ItineraryDraft> = {}): ItineraryDraft {
  return {
    title: '  崂山一日游  ',
    date: '2026-10-02',
    time: '09:00',
    endTime: '',
    location: '',
    note: '',
    transport: '',
    blocks: [],
    ...over,
  };
}

describe('cleanItineraryBlocks', () => {
  it('丢掉空块、裁掉首尾空白、缺 url 的链接不提交', () => {
    const blocks: ItineraryBlock[] = [
      { type: 'text', text: '  带上水  ' },
      { type: 'quote', text: '   ' },
      { type: 'code', text: ' G1234 ' },
      { type: 'link', text: '攻略', url: 'https://example.com/x' },
      { type: 'link', text: '只有文字', url: '   ' },
      { type: 'image', assetId: '42', caption: '  截图  ' },
      { type: 'image' },
    ];

    expect(cleanItineraryBlocks(blocks)).toEqual([
      { type: 'text', text: '带上水' },
      { type: 'code', text: 'G1234' },
      { type: 'link', text: '攻略', url: 'https://example.com/x' },
      { type: 'image', assetId: '42', caption: '截图' },
    ]);
  });
});

describe('draftToCreateInput', () => {
  it('只填标题和时间时，空地点/备注/交通不下发', () => {
    expect(draftToCreateInput(draft(), '10', '20')).toEqual({
      tripId: '10',
      familyId: '20',
      title: '崂山一日游',
      startAt: '2026-10-02T09:00',
    });
  });

  it('结束时间与开始时间同一天', () => {
    const input = draftToCreateInput(draft({ endTime: '11:30' }), '1', '2');
    expect(input.endAt).toBe('2026-10-02T11:30');
  });

  it('地点/备注/交通/坐标/正文块按填写下发', () => {
    const input = draftToCreateInput(
      draft({
        location: ' 崂山 ',
        note: ' 带水 ',
        transport: 'CAR',
        lat: 36.1,
        lng: 120.5,
        blocks: [{ type: 'text', text: ' 门票提前订 ' }],
      }),
      '1',
      '2',
    );

    expect(input).toMatchObject({
      location: '崂山',
      note: '带水',
      transport: 'CAR',
      lat: 36.1,
      lng: 120.5,
      blocks: [{ type: 'text', text: '门票提前订' }],
    });
  });
});

describe('nextSlotDefaults', () => {
  it('有结束时间就紧接结束时间', () => {
    expect(nextSlotDefaults({ date: '2026-10-02', time: '09:00', endTime: '10:30' })).toEqual({
      date: '2026-10-02',
      time: '10:30',
    });
  });

  it('没有结束时间沿用开始时间、日期不变', () => {
    expect(nextSlotDefaults({ date: '2026-10-02', time: '09:00', endTime: '' })).toEqual({
      date: '2026-10-02',
      time: '09:00',
    });
  });
});

describe('draftTimeText', () => {
  it('有时间段显示 MM-DD HH:mm-HH:mm', () => {
    expect(draftTimeText({ date: '2026-10-02', time: '09:00', endTime: '10:30' })).toBe(
      '10-02 09:00-10:30',
    );
  });

  it('没有结束时间只写开始，不出现多余横杠', () => {
    expect(draftTimeText({ date: '2026-10-02', time: '09:00', endTime: '' })).toBe('10-02 09:00');
  });
});

describe('MAX_BATCH_SLOTS', () => {
  it('上限是个可用的正整数，避免一次保存过多串行请求', () => {
    expect(Number.isInteger(MAX_BATCH_SLOTS)).toBe(true);
    expect(MAX_BATCH_SLOTS).toBeGreaterThan(1);
  });
});
