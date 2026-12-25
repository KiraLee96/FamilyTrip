/**
 * 服务端多币种记账与手动覆盖汇率回归测试
 * ============================================================================
 * 覆盖：
 *   · 常用外币（JPY / THB / MYR / SGD / GBP / AUD）精度与折算正确
 *   · 参考汇率缺失且未传 manualRate 时返回 5006，绝不回退 1:1
 *   · 传 manualRate 时优先按手动汇率折算，rateSource = 'MANUAL'
 *   · PATCH /expenses/:id 修改 manualRate 时重算 amountBase 与 exchangeRate
 */

import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/composition-root.js';
import { MemoryTableDriver } from '../src/common/db/table-client.js';
import { ErrorCode } from '../src/common/errors/error-code.js';
import { mustOk, req, scaffold } from './helpers.js';

describe('expense · 多币种与手动覆盖汇率', () => {
  it('无汇率源且未传 manualRate 时拒绝外币记账（5006，不回退 1:1）', async () => {
    const app = buildApp({ driver: new MemoryTableDriver(), mediaPublicBaseUrl: 'https://m.test' });
    const s = await scaffold(app, 'fx_missing');

    const res = await app.dispatch(
      req('POST', '/expenses', {
        token: s.token,
        body: {
          tripId: s.tripId,
          familyId: s.familyId,
          title: '东京地铁卡',
          amount: '12000',
          currency: 'JPY',
          spentAt: '2026-08-01',
        },
      }),
    );

    expect(res.envelope.code).toBe(ErrorCode.FX_SOURCE_MISCONFIGURED);
  });

  it('传 manualRate 时即使无外部汇率源也可精确折算落库，并支持 PATCH 改汇率', async () => {
    const app = buildApp({ driver: new MemoryTableDriver(), mediaPublicBaseUrl: 'https://m.test' });
    const s = await scaffold(app, 'fx_manual');

    const created = mustOk<{
      expense: {
        id: string;
        amount: string;
        currency: string;
        amountBase: string | null;
        rateSource: string;
        version: number;
      };
    }>(
      await app.dispatch(
        req('POST', '/expenses', {
          token: s.token,
          body: {
            tripId: s.tripId,
            familyId: s.familyId,
            title: '大阪晚餐',
            amount: '12000',
            currency: 'JPY',
            manualRate: '20',
            spentAt: '2026-08-01',
          },
        }),
      ),
    );

    // 12000 JPY / 20 = 600.00 CNY = 60000 分（不是 600 分！）
    expect(created.expense.currency).toBe('JPY');
    expect(created.expense.amount).toBe('12000');
    expect(created.expense.amountBase).toBe('60000');
    expect(created.expense.rateSource).toBe('MANUAL');

    // 修改 manualRate 为 25 → 12000 / 25 = 480.00 CNY = 48000 分
    const updated = mustOk<{
      expense: {
        amountBase: string | null;
        rateSource: string;
      };
    }>(
      await app.dispatch(
        req('PATCH', `/expenses/${created.expense.id}`, {
          token: s.token,
          body: {
            version: created.expense.version,
            manualRate: '25',
          },
        }),
      ),
    );
    expect(updated.expense.amountBase).toBe('48000');
    expect(updated.expense.rateSource).toBe('MANUAL');
  });

  it('常用外币（THB / MYR / SGD / GBP / AUD）可走人工录入汇率精确折算', async () => {
    const app = buildApp({ driver: new MemoryTableDriver(), mediaPublicBaseUrl: 'https://m.test' });
    const s = await scaffold(app, 'fx_common');

    // 人工录入 1 CNY = 4.60 THB
    mustOk(
      await app.dispatch(
        req('POST', '/fx/rates', {
          token: s.token,
          body: {
            base: 'CNY',
            quote: 'THB',
            rate: '4.60',
            rateDate: '2026-08-01',
            source: 'MANUAL_ENTRY',
          },
        }),
      ),
    );

    const thbExpense = mustOk<{
      expense: { amount: string; currency: string; amountBase: string | null };
    }>(
      await app.dispatch(
        req('POST', '/expenses', {
          token: s.token,
          body: {
            tripId: s.tripId,
            familyId: s.familyId,
            title: '曼谷打车',
            amount: '460.00',
            currency: 'THB',
            spentAt: '2026-08-01',
          },
        }),
      ),
    );
    expect(thbExpense.expense.currency).toBe('THB');
    expect(thbExpense.expense.amount).toBe('46000');
    expect(thbExpense.expense.amountBase).toBe('10000'); // 100.00 CNY

    // MYR / SGD / GBP / AUD 配合 manualRate 均能正常识别精度
    for (const cur of ['MYR', 'SGD', 'GBP', 'AUD']) {
      const r = mustOk<{ expense: { currency: string; amount: string; amountBase: string } }>(
        await app.dispatch(
          req('POST', '/expenses', {
            token: s.token,
            body: {
              tripId: s.tripId,
              familyId: s.familyId,
              title: `${cur} 消费`,
              amount: '100.00',
              currency: cur,
              manualRate: '0.5',
              spentAt: '2026-08-01',
            },
          }),
        ),
      );
      expect(r.expense.currency).toBe(cur);
      expect(r.expense.amount).toBe('10000');
      expect(r.expense.amountBase).toBe('20000'); // 200.00 CNY
    }
  });
});
