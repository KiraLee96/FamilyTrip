/**
 * 清单分组回归基线（issue #32）
 * ============================================================================
 * 锁三件事：
 *   1. 预设分组按 ITEM_CATEGORIES 顺序，未分类垫底；
 *   2. 自定义分组排在预设之后、未分类之前；
 *   3. 空分组字段归到未分类，且不改动传入数组（不改顺序、不加字段）。
 */

import { describe, expect, it } from 'vitest';

import { groupChecklistItems, UNCATEGORIZED } from '../checklistGroup';

describe('groupChecklistItems · 清单分组', () => {
  it('预设分组按既定顺序排列，「未分类」垫底', () => {
    const groups = groupChecklistItems([
      { name: '雨伞', category: '其他' },
      { name: '袜子', category: '衣物' },
      { name: '充电宝', category: '电子' },
      { name: '身份证', category: '证件' },
      { name: '神秘道具' },
    ]);
    expect(groups.map((g) => g.category)).toEqual(['证件', '电子', '衣物', '其他', UNCATEGORIZED]);
    expect(groups[0]!.items).toEqual([{ name: '身份证', category: '证件' }]);
    expect(groups[4]!.items).toEqual([{ name: '神秘道具' }]);
  });

  it('自定义分组排在预设之后、未分类之前', () => {
    const groups = groupChecklistItems([
      { name: '帐篷', category: '露营' },
      { name: '身份证', category: '证件' },
      { name: '围巾', category: '衣物' },
      { name: '指甲刀' },
    ]);
    expect(groups.map((g) => g.category)).toEqual(['证件', '衣物', '露营', UNCATEGORIZED]);
  });

  it('空串分组归入未分类，同组保持原始顺序', () => {
    const groups = groupChecklistItems([
      { name: 'A', category: '电子' },
      { name: 'B', category: '' },
      { name: 'C', category: '电子' },
      { name: 'D' },
    ]);
    expect(groups.map((g) => g.category)).toEqual(['电子', UNCATEGORIZED]);
    expect(groups[0]!.items.map((i) => i.name)).toEqual(['A', 'C']);
    expect(groups[1]!.items.map((i) => i.name)).toEqual(['B', 'D']);
  });

  it('不修改传入数组与元素', () => {
    const input = [{ name: '身份证', category: '证件' }, { name: '雨伞' }];
    const snapshot = JSON.parse(JSON.stringify(input)) as typeof input;
    groupChecklistItems(input);
    expect(input).toEqual(snapshot);
  });
});
