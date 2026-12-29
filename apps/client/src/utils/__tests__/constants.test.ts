/**
 * 新建行程默认清单种子单测
 * ============================================================================
 * 校验 defaultChecklistFor 返回的分类归属：
 *   - 预订往返机票 / 车票、预订住宿归到「要做的事」（TODO）且为家庭共享（SHARED）
 *   - 整理证件、充电设备归到「要带的东西」（PACK）且为个人携带（PERSONAL），带对应分类
 */

import { describe, expect, it } from 'vitest';

import { defaultChecklistFor } from '../constants';

describe('defaultChecklistFor · 新建行程默认清单', () => {
  it('无日期时返回四项默认清单，车票与住宿归入 TODO，证件与充电归入 PACK', () => {
    const seeds = defaultChecklistFor();
    expect(seeds).toHaveLength(4);

    const ticket = seeds.find((s) => s.title.includes('机票 / 车票'));
    const hotel = seeds.find((s) => s.title.includes('住宿'));
    const idCard = seeds.find((s) => s.title.includes('证件'));
    const charger = seeds.find((s) => s.title.includes('充电设备'));

    expect(ticket).toEqual({
      title: '预订往返机票 / 车票',
      scope: 'SHARED',
      kind: 'TODO',
    });
    expect(hotel).toEqual({
      title: '预订住宿',
      scope: 'SHARED',
      kind: 'TODO',
    });
    expect(idCard).toEqual({
      title: '整理证件（身份证 / 护照）',
      scope: 'PERSONAL',
      kind: 'PACK',
      category: '证件',
    });
    expect(charger).toEqual({
      title: '充电设备（充电宝 + 数据线）',
      scope: 'PERSONAL',
      kind: 'PACK',
      category: '电子',
    });
  });

  it('有起止日期时住宿条目带上实际晚数且仍为 TODO', () => {
    const seeds = defaultChecklistFor('2026-10-01', '2026-10-05');
    const hotel = seeds.find((s) => s.title.includes('住宿'));

    expect(hotel).toEqual({
      title: '预订住宿（4 晚）',
      scope: 'SHARED',
      kind: 'TODO',
    });
  });

  it('单日往返（0 晚）时住宿条目保持通用文案且为 TODO', () => {
    const seeds = defaultChecklistFor('2026-10-01', '2026-10-01');
    const hotel = seeds.find((s) => s.title.includes('住宿'));

    expect(hotel?.title).toBe('预订住宿');
    expect(hotel?.kind).toBe('TODO');
  });
});
