/**
 * 花销多币种与汇率工具回归测试（F-04 / F-05 / F-06 / F-08）
 * ============================================================================
 * 覆盖：
 *   · 常用币种配置与最小单位转换（JPY 0 位、CNY 2 位、KWD 3 位）
 *   · 原币千分位格式化与双币展示文案（人民币单币 / 外币双币 / 缺折算额待补）
 *   · 自动汇率预览与手动覆盖汇率折算
 *   · 参考汇率缺失且未手动填写时，绝不静默回退 1:1
 *   · Mock 客户端多币种记账、修改汇率、缺汇率拒绝与汇总口径
 */

import { describe, expect, it } from 'vitest';

import { createMockClient } from '../../api/mock';
import {
  EXPENSE_CURRENCIES,
  formatCurrencyAmount,
  formatExpenseAmounts,
  minorToAmount,
  previewExpenseCny,
} from '../fx';

describe('多币种配置与最小单位还原', () => {
  it('包含默认 CNY 与常用 10 种外币', () => {
    const codes = EXPENSE_CURRENCIES.map((c) => c.code);
    expect(codes[0]).toBe('CNY');
    for (const expected of ['JPY', 'USD', 'HKD', 'EUR', 'MYR', 'THB', 'SGD', 'GBP', 'KRW', 'AUD']) {
      expect(codes).toContain(expected);
    }
  });

  it('按币种精度还原最小货币单位（JPY 0 位、CNY 2 位、KWD 3 位）', () => {
    expect(minorToAmount('12000', 'JPY')).toBe('12000');
    expect(minorToAmount('56000', 'CNY')).toBe('560.00');
    expect(minorToAmount('5', 'CNY')).toBe('0.05');
    expect(minorToAmount('1500', 'KWD')).toBe('1.500');
  });
});

describe('多币种格式化与双币展示（F-05）', () => {
  it('原币符号与千分位格式化', () => {
    expect(formatCurrencyAmount('368.00', 'CNY')).toBe('¥368.00');
    expect(formatCurrencyAmount('2160.00', 'CNY')).toBe('¥2,160.00');
    expect(formatCurrencyAmount('12000', 'JPY')).toBe('JP¥12,000');
    expect(formatCurrencyAmount('85.5', 'USD')).toBe('US$85.50');
    expect(formatCurrencyAmount('1200', 'THB')).toBe('฿1,200.00');
    expect(formatCurrencyAmount('45.80', 'MYR')).toBe('RM45.80');
  });

  it('人民币花销仅单币展示', () => {
    expect(
      formatExpenseAmounts({ amount: '368.00', currency: 'CNY', amountCny: '368.00' }),
    ).toEqual({
      isForeign: false,
      primary: '¥368.00',
      pendingRate: false,
    });
  });

  it('外币花销同时展示原币金额与约合人民币金额', () => {
    expect(formatExpenseAmounts({ amount: '12000', currency: 'JPY', amountCny: '560.00' })).toEqual(
      {
        isForeign: true,
        primary: 'JP¥12,000',
        secondary: '约 ¥560.00',
        pendingRate: false,
      },
    );
  });

  it('外币缺少人民币折算额时标记待补汇率，绝不按 1:1 伪装成人民币', () => {
    const view = formatExpenseAmounts({ amount: '12000', currency: 'JPY' });
    expect(view).toEqual({
      isForeign: true,
      primary: 'JP¥12,000',
      secondary: '暂未折算人民币',
      pendingRate: true,
    });
    expect(view.secondary).not.toContain('12,000');
  });
});

describe('汇率预览与手动覆盖（F-06 / F-08）', () => {
  it('人民币无需汇率换算', () => {
    expect(previewExpenseCny({ amount: '368', currency: 'CNY' })).toEqual({
      status: 'same_currency',
      amountCny: '368.00',
    });
  });

  it('有参考汇率时实时折合人民币', () => {
    expect(
      previewExpenseCny({
        amount: '12000',
        currency: 'JPY',
        autoRate: '20.85000000',
      }),
    ).toEqual({
      status: 'ready',
      source: 'AUTO',
      effectiveRate: '20.85000000',
      amountCny: '575.54',
    });
  });

  it('填写手动汇率时优先按手动汇率覆盖折算', () => {
    expect(
      previewExpenseCny({
        amount: '12000',
        currency: 'JPY',
        autoRate: '20.85000000',
        manualRate: '20',
      }),
    ).toEqual({
      status: 'ready',
      source: 'MANUAL',
      effectiveRate: '20',
      amountCny: '600.00',
    });
  });

  it('手动汇率格式非法（0 或负数或文字）时给出报错提示', () => {
    const zeroRes = previewExpenseCny({
      amount: '12000',
      currency: 'JPY',
      autoRate: '20.85',
      manualRate: '0',
    });
    expect(zeroRes.status).toBe('invalid_manual_rate');

    const badRes = previewExpenseCny({
      amount: '12000',
      currency: 'JPY',
      manualRate: 'abc',
    });
    expect(badRes.status).toBe('invalid_manual_rate');
  });

  it('参考汇率暂缺且未手动填写时返回 missing_rate，绝不静默回退 1:1', () => {
    const res = previewExpenseCny({
      amount: '12000',
      currency: 'JPY',
      rateLoading: false,
    });
    expect(res.status).toBe('missing_rate');
    if (res.status === 'missing_rate') {
      expect(res.message).toContain('手动填写汇率');
      expect(res.message).toContain('1:1');
    }
  });
});

describe('Mock 客户端多币种记账与更新回归', () => {
  it('支持外币自动汇率记账、手动覆盖汇率修改与人民币汇总同步', async () => {
    const client = createMockClient();
    const created = await client.createExpense({
      tripId: '102',
      familyId: '10',
      title: '大阪拉面',
      amount: '10425',
      currency: 'JPY',
      category: '餐饮',
      spentAt: '2027-02-15',
    });
    expect(created.currency).toBe('JPY');
    expect(created.amount).toBe('10425');
    expect(created.amountCny).toBe('500.00');
    expect(created.exchangeRate).toBe('20.85000000');

    // 手动覆盖汇率更新为 1 CNY = 20 JPY → 521.25 CNY
    const updated = await client.updateExpense(created.id, {
      manualRate: '20',
    });
    expect(updated.amountCny).toBe('521.25');
    expect(updated.exchangeRate).toBe('20');
    expect(updated.rateSource).toBe('MANUAL');

    const summary = await client.expenseSummary('102');
    expect(summary.totalCny).toBe('521.25');
  });

  it('未知外币无参考汇率且未填手动汇率时拒绝 1:1 兜底（5006）', async () => {
    const client = createMockClient();
    await expect(
      client.createExpense({
        tripId: '102',
        familyId: '10',
        title: '冷门币种支出',
        amount: '100',
        currency: 'BHD',
      }),
    ).rejects.toMatchObject({ code: 5006 });

    // 手动填写汇率后允许成功录入
    const ok = await client.createExpense({
      tripId: '102',
      familyId: '10',
      title: '冷门币种支出',
      amount: '10',
      currency: 'BHD',
      manualRate: '0.05',
    });
    expect(ok.amountCny).toBe('200.00');
    expect(ok.rateSource).toBe('MANUAL');
  });
});
