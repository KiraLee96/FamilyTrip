/**
 * 花销分类对比计算工具单元测试（用例 F-07）
 * ============================================================================
 * 覆盖：
 *   · 多分类金额排序与占比（保留 1 位小数，合计近似 100%）
 *   · 从明细 expenses 按类目聚合笔数，无类目统一归入「未分类」
 *   · 同行人数人均计算（含 <= 0 / 缺省按 1 兜底）
 *   · 零花销边界（不出现 NaN / Infinity）
 *   · 设定总预算与未设预算时的预算占比计算
 */

import { describe, expect, it } from 'vitest';

import { buildCategoryCompare } from '../expenseCompare';

describe('buildCategoryCompare（花销分类对比表）', () => {
  it('正确计算多分类占比、笔数聚合与人均金额，并按金额降序排列', () => {
    const result = buildCategoryCompare({
      byCategory: [
        { category: '餐饮', amountCny: '600.00' },
        { category: '交通', amountCny: '1200.00' },
        { category: '门票', amountCny: '600.00' },
      ],
      expenses: [
        { category: '交通' },
        { category: '餐饮' },
        { category: '餐饮' },
        { category: '餐饮' },
        { category: '门票' },
        { category: '门票' },
      ],
      totalCny: '2400.00',
      memberCount: 3,
    });

    expect(result.memberCount).toBe(3);
    expect(result.totalCny).toBe('2400.00');
    expect(result.totalCount).toBe(6);
    expect(result.totalPerPersonCny).toBe('800.00');
    expect(result.budgetYuan).toBeNull();
    expect(result.totalBudgetPercent).toBeNull();

    expect(result.rows).toEqual([
      {
        category: '交通',
        count: 1,
        amountCny: '1200.00',
        amountValue: 1200,
        sharePercent: 50,
        perPersonCny: '400.00',
        perPersonValue: 400,
        budgetPercent: null,
      },
      {
        category: '餐饮',
        count: 3,
        amountCny: '600.00',
        amountValue: 600,
        sharePercent: 25,
        perPersonCny: '200.00',
        perPersonValue: 200,
        budgetPercent: null,
      },
      {
        category: '门票',
        count: 2,
        amountCny: '600.00',
        amountValue: 600,
        sharePercent: 25,
        perPersonCny: '200.00',
        perPersonValue: 200,
        budgetPercent: null,
      },
    ]);
  });

  it('无类目明细与空类目汇总均归入「未分类」并保留 1 位小数占比', () => {
    const result = buildCategoryCompare({
      byCategory: [
        { category: '住宿', amountCny: '100.00' },
        { category: '交通', amountCny: '100.00' },
        { category: '', amountCny: '100.00' },
      ],
      expenses: [
        { category: '住宿' },
        { category: '交通' },
        { category: undefined },
        { category: '   ' },
      ],
      totalCny: '300.00',
      memberCount: 2,
    });

    const uncategorized = result.rows.find((r) => r.category === '未分类');
    expect(uncategorized).toEqual({
      category: '未分类',
      count: 2,
      amountCny: '100.00',
      amountValue: 100,
      sharePercent: 33.3,
      perPersonCny: '50.00',
      perPersonValue: 50,
      budgetPercent: null,
    });

    const shareSum = result.rows.reduce((sum, r) => sum + r.sharePercent, 0);
    expect(shareSum).toBeCloseTo(99.9, 1);
  });

  it('同行人数 <= 0 或缺省时默认按 1 人计算人均', () => {
    const zeroMembers = buildCategoryCompare({
      byCategory: [{ category: '餐饮', amountCny: '250.00' }],
      expenses: [{ category: '餐饮' }],
      totalCny: '250.00',
      memberCount: 0,
    });
    expect(zeroMembers.memberCount).toBe(1);
    expect(zeroMembers.totalPerPersonCny).toBe('250.00');
    expect(zeroMembers.rows[0]?.perPersonCny).toBe('250.00');

    const negativeMembers = buildCategoryCompare({
      byCategory: [{ category: '餐饮', amountCny: '250.00' }],
      expenses: [{ category: '餐饮' }],
      totalCny: '250.00',
      memberCount: -3,
    });
    expect(negativeMembers.memberCount).toBe(1);
    expect(negativeMembers.rows[0]?.perPersonCny).toBe('250.00');
  });

  it('零花销边界安全返回 0 占比且不产生 NaN', () => {
    const empty = buildCategoryCompare({
      byCategory: [],
      expenses: [],
      totalCny: '0.00',
      memberCount: 4,
    });
    expect(empty.rows).toEqual([]);
    expect(empty.totalCount).toBe(0);
    expect(empty.totalCny).toBe('0.00');
    expect(empty.totalPerPersonCny).toBe('0.00');

    const zeroAmountWithRows = buildCategoryCompare({
      byCategory: [{ category: '购物', amountCny: '0.00' }],
      expenses: [{ category: '购物' }],
      totalCny: '0.00',
      memberCount: 0,
      budgetMinor: '100000',
    });
    expect(zeroAmountWithRows.rows[0]).toEqual({
      category: '购物',
      count: 1,
      amountCny: '0.00',
      amountValue: 0,
      sharePercent: 0,
      perPersonCny: '0.00',
      perPersonValue: 0,
      budgetPercent: 0,
    });
    expect(zeroAmountWithRows.totalBudgetPercent).toBe(0);
  });

  it('设置总预算时正确计算各分类与总花销占预算比例', () => {
    const result = buildCategoryCompare({
      byCategory: [
        { category: '住宿', amountCny: '1500.00' },
        { category: '餐饮', amountCny: '750.00' },
      ],
      expenses: [{ category: '住宿' }, { category: '餐饮' }, { category: '餐饮' }],
      totalCny: '2250.00',
      memberCount: 3,
      budgetMinor: '500000', // 5000.00 元
    });

    expect(result.budgetYuan).toBe('5000.00');
    expect(result.totalBudgetPercent).toBe(45);
    expect(result.rows[0]).toMatchObject({
      category: '住宿',
      sharePercent: 66.7,
      budgetPercent: 30,
      perPersonCny: '500.00',
    });
    expect(result.rows[1]).toMatchObject({
      category: '餐饮',
      sharePercent: 33.3,
      budgetPercent: 15,
      perPersonCny: '250.00',
    });
  });

  it('当明细存在而汇总暂缺该类目时仍保留 0 元分类记录保证总笔数一致', () => {
    const result = buildCategoryCompare({
      byCategory: [{ category: '交通', amountCny: '100.00' }],
      expenses: [{ category: '交通' }, { category: '购物' }],
      totalCny: '100.00',
      memberCount: 2,
    });

    expect(result.totalCount).toBe(2);
    expect(result.rows.map((r) => [r.category, r.count, r.amountCny])).toEqual([
      ['交通', 1, '100.00'],
      ['购物', 1, '0.00'],
    ]);
  });
});
