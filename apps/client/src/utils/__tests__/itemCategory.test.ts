/**
 * 物品自动归类的回归基线（反馈「物品清单批量导入自动分类」）
 * ============================================================================
 * 锁三件事：
 *   1. 常见物品能落到对应类型（证件 / 电子 / 衣物 / 洗护 / 药品 / 食品 / 母婴 / 其他）；
 *   2. 跨类关键词不能互相误伤（防晒霜 ≠ 衣物、牛奶 ≠ 母婴、纸尿裤 ≠ 衣物）；
 *   3. 认不出的物品返回空串（前端归「未分类」），批量归类时保持原样。
 */

import { describe, expect, it } from 'vitest';

import { autoCategorizeItems, guessItemCategory } from '../itemCategory';
import { ITEM_CATEGORIES } from '../constants';

describe('guessItemCategory · 按名称猜类型', () => {
  const cases: Array<[string, string]> = [
    ['身份证', '证件'],
    ['护照', '证件'],
    ['充电宝', '电子'],
    ['数据线', '电子'],
    ['防晒衣', '衣物'],
    ['袜子', '衣物'],
    ['防晒霜', '洗护'],
    ['牙刷', '洗护'],
    ['晕车药', '药品'],
    ['创可贴', '药品'],
    ['矿泉水', '食品'],
    ['牛奶', '食品'],
    ['奶粉', '母婴'],
    ['纸尿裤', '母婴'],
    ['雨伞', '其他'],
    ['行李箱', '其他'],
  ];

  for (const [name, expected] of cases) {
    it(`${name} → ${expected}`, () => {
      expect(guessItemCategory(name)).toBe(expected);
    });
  }

  it('猜不到返回空串（前端归「未分类」）', () => {
    expect(guessItemCategory('神秘道具')).toBe('');
    expect(guessItemCategory('   ')).toBe('');
  });

  it('只返回既定分类', () => {
    for (const name of ['儿童牙刷', '婴儿湿巾', '酸奶', '泳镜', '露营灯']) {
      const cat = guessItemCategory(name);
      if (cat !== '') expect(ITEM_CATEGORIES).toContain(cat);
    }
  });

  it('英文关键词不区分大小写', () => {
    expect(guessItemCategory('Power Bank')).toBe('电子');
    expect(guessItemCategory('IPAD')).toBe('电子');
    expect(guessItemCategory('Kindle')).toBe('电子');
  });
});

describe('autoCategorizeItems · 批量归类', () => {
  it('逐条按名称归类，保留数量；认不出的不带 category', () => {
    expect(
      autoCategorizeItems([
        { name: '身份证', quantity: 1 },
        { name: '袜子', quantity: 3 },
        { name: '神秘道具', quantity: 1 },
      ]),
    ).toEqual([
      { name: '身份证', quantity: 1, category: '证件' },
      { name: '袜子', quantity: 3, category: '衣物' },
      { name: '神秘道具', quantity: 1 },
    ]);
  });

  it('认不出时用传入的兜底分类', () => {
    expect(autoCategorizeItems([{ name: '神秘道具', quantity: 1 }], '其他')).toEqual([
      { name: '神秘道具', quantity: 1, category: '其他' },
    ]);
  });

  it('自动识别优先于兜底分类，不会被整段覆盖', () => {
    expect(
      autoCategorizeItems(
        [
          { name: '充电宝', quantity: 1 },
          { name: '神秘道具', quantity: 2 },
        ],
        '衣物',
      ),
    ).toEqual([
      { name: '充电宝', quantity: 1, category: '电子' },
      { name: '神秘道具', quantity: 2, category: '衣物' },
    ]);
  });

  it('空数组不报错', () => {
    expect(autoCategorizeItems([])).toEqual([]);
  });
});
