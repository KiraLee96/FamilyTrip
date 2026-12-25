/**
 * 清单分组回归基线（issue #32）
 * ============================================================================
 * 锁三件事：
 *   1. 预设分组按 ITEM_CATEGORIES 顺序，未分类垫底；
 *   2. 自定义分组排在预设之后、未分类之前；
 *   3. 空分组字段归到未分类，且不改动传入数组（不改顺序、不加字段）。
 */

import { describe, expect, it } from 'vitest';

import {
  CUSTOM_PACK_SECTION_KEY,
  CUSTOM_PACK_SECTION_TITLE,
  FALLBACK_TEMPLATE_TITLE,
  groupChecklistItems,
  groupPackItemsByTemplate,
  UNCATEGORIZED,
} from '../checklistGroup';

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

describe('groupPackItemsByTemplate · 行程打包物品按来源清单分组', () => {
  it('按 templateId 分成独立清单区块，手动添加项归入「本次额外携带」垫底，且保留内部分组', () => {
    const sections = groupPackItemsByTemplate([
      { title: '防晒霜', category: '洗护' },
      {
        title: '充电宝',
        category: '电子',
        templateId: 'tpl-1',
        templateName: '家庭出行常用',
        scope: 'SHARED',
      },
      {
        title: '泳衣',
        category: '衣物',
        templateId: 'tpl-2',
        templateName: '海边专项',
        scope: 'PERSONAL',
      },
      {
        title: '身份证',
        category: '证件',
        templateId: 'tpl-1',
        templateName: '家庭出行常用',
        scope: 'SHARED',
      },
    ]);

    expect(sections.map((s) => s.title)).toEqual([
      '家庭出行常用',
      '海边专项',
      CUSTOM_PACK_SECTION_TITLE,
    ]);
    expect(sections[0]!.source).toBe('TEMPLATE');
    expect(sections[0]!.scope).toBe('SHARED');
    expect(sections[0]!.hasGroups).toBe(true);
    expect(sections[0]!.groups.map((g) => g.category)).toEqual(['证件', '电子']);

    expect(sections[1]!.source).toBe('TEMPLATE');
    expect(sections[1]!.scope).toBe('PERSONAL');

    expect(sections[2]!.key).toBe(CUSTOM_PACK_SECTION_KEY);
    expect(sections[2]!.source).toBe('CUSTOM');
    expect(sections[2]!.items.map((i) => i.title)).toEqual(['防晒霜']);
  });

  it('老后端未返回 templateName 时支持 lookup 补名，否则回退默认标题', () => {
    const sections = groupPackItemsByTemplate(
      [
        { title: '护照', templateId: 'tpl-a' },
        { title: '水杯', templateId: 'tpl-b' },
      ],
      { 'tpl-a': '出国清单' },
    );

    expect(sections.map((s) => s.title)).toEqual(['出国清单', FALLBACK_TEMPLATE_TITLE]);
    expect(sections[0]!.hasGroups).toBe(false);
  });
});
