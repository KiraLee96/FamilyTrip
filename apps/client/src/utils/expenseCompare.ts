/**
 * 花销分类对比计算工具（用例 F-07）
 * ============================================================================
 * 纯计算模块，零 React / Taro 依赖，供花销页分类对比表与单元测试共用。
 * 金额内部统一折算为「分」整数做四舍五入，避免浮点误差。
 */

import type { Expense, ExpenseSummary } from '../api/types';

export interface BuildCategoryCompareInput {
  /** 按分类汇总（来自 ExpenseSummary.byCategory） */
  byCategory: ReadonlyArray<ExpenseSummary['byCategory'][number]>;
  /** 明细列表，用于按类目聚合笔数；缺省视为空 */
  expenses?: ReadonlyArray<Pick<Expense, 'category'>>;
  /** 总花销（人民币，元） */
  totalCny: string | number;
  /** 本趟同行人数；<= 0 或非有限数时默认按 1 处理 */
  memberCount?: number | null;
  /** 行程总预算（最小货币单位整数字符串/数字，如 CNY 的「分」）；可选 */
  budgetMinor?: string | number | null;
}

export interface CategoryCompareRow {
  /** 分类名称（无类目统一归入「未分类」） */
  category: string;
  /** 该分类笔数（从 expenses 按类目聚合） */
  count: number;
  /** 该分类人民币金额（元，固定 2 位小数） */
  amountCny: string;
  /** 该分类人民币金额数值（元） */
  amountValue: number;
  /** 占总花销百分比（保留 1 位小数，如 37.5；零花销时为 0） */
  sharePercent: number;
  /** 人均金额（元，固定 2 位小数） */
  perPersonCny: string;
  /** 人均金额数值（元） */
  perPersonValue: number;
  /** 占总预算百分比（保留 1 位小数）；未设总预算时为 null */
  budgetPercent: number | null;
}

export interface CategoryCompareSummary {
  /** 各分类对比行（按金额从高到低排序，金额相同时按笔数降序） */
  rows: CategoryCompareRow[];
  /** 实际参与人均计算的人数（>= 1） */
  memberCount: number;
  /** 总花销（元，固定 2 位小数） */
  totalCny: string;
  /** 明细总笔数 */
  totalCount: number;
  /** 人均总花销（元，固定 2 位小数） */
  totalPerPersonCny: string;
  /** 总预算（元，固定 2 位小数）；未设预算时为 null */
  budgetYuan: string | null;
  /** 总花销占总预算百分比（保留 1 位小数）；未设预算时为 null */
  totalBudgetPercent: number | null;
}

/** 规范化分类名称：空串或空白字符统一归入「未分类」 */
function normalizeCategory(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  return trimmed === '' ? '未分类' : trimmed;
}

/** 将人民币「元」字符串或数字安全转为整数「分」 */
function yuanToFen(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

/** 将整数「分」格式化为保留 2 位小数的「元」字符串 */
function fenToYuanString(fen: number): string {
  return (fen / 100).toFixed(2);
}

/** 计算百分比并四舍五入保留 1 位小数；分母 <= 0 返回 0 */
function roundPercent(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

/** 解析有效同行人数，<= 0 或非法值默认按 1 */
function normalizeMemberCount(raw?: number | null): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return raw;
}

/** 解析有效总预算（单位：分）；未设置或 <= 0 返回 null */
function parseBudgetFen(budgetMinor?: string | number | null): number | null {
  if (budgetMinor === null || budgetMinor === undefined) return null;
  if (typeof budgetMinor === 'string' && budgetMinor.trim() === '') return null;
  const num = typeof budgetMinor === 'number' ? budgetMinor : Number(budgetMinor.trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num);
}

/**
 * 构建花销分类对比表数据。
 *
 * 按分类汇总人民币金额、明细分笔数、占总花销百分比、人均金额，
 * 若设置了行程总预算，同步计算各分类占总预算的比例。
 */
export function buildCategoryCompare(input: BuildCategoryCompareInput): CategoryCompareSummary {
  const safeMemberCount = normalizeMemberCount(input.memberCount);
  const totalFen = Math.max(0, yuanToFen(input.totalCny));
  const budgetFen = parseBudgetFen(input.budgetMinor);

  const amountFenMap = new Map<string, number>();
  for (const item of input.byCategory) {
    const cat = normalizeCategory(item.category);
    amountFenMap.set(cat, (amountFenMap.get(cat) ?? 0) + yuanToFen(item.amountCny));
  }

  const countMap = new Map<string, number>();
  const expenses = input.expenses ?? [];
  for (const expense of expenses) {
    const cat = normalizeCategory(expense.category);
    countMap.set(cat, (countMap.get(cat) ?? 0) + 1);
    if (!amountFenMap.has(cat)) {
      amountFenMap.set(cat, 0);
    }
  }

  const rows: CategoryCompareRow[] = [];
  for (const [category, amountFen] of amountFenMap.entries()) {
    const count = countMap.get(category) ?? 0;
    const perPersonFen = Math.round(amountFen / safeMemberCount);
    rows.push({
      category,
      count,
      amountCny: fenToYuanString(amountFen),
      amountValue: amountFen / 100,
      sharePercent: totalFen > 0 ? roundPercent(amountFen, totalFen) : 0,
      perPersonCny: fenToYuanString(perPersonFen),
      perPersonValue: perPersonFen / 100,
      budgetPercent: budgetFen !== null ? roundPercent(amountFen, budgetFen) : null,
    });
  }

  rows.sort((a, b) => {
    if (b.amountValue !== a.amountValue) {
      return b.amountValue - a.amountValue;
    }
    return b.count - a.count;
  });

  const totalPerPersonFen = Math.round(totalFen / safeMemberCount);

  return {
    rows,
    memberCount: safeMemberCount,
    totalCny: fenToYuanString(totalFen),
    totalCount: expenses.length,
    totalPerPersonCny: fenToYuanString(totalPerPersonFen),
    budgetYuan: budgetFen !== null ? fenToYuanString(budgetFen) : null,
    totalBudgetPercent: budgetFen !== null ? roundPercent(totalFen, budgetFen) : null,
  };
}
