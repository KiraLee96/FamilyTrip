/**
 * 汇率换算（前端展示精度）
 * ============================================================================
 * 🔴 定位：**只做界面展示**。真正落库的金额折算走服务端
 *    `POST /fx/convert-batch`（decimal.js + 最小货币单位整数），
 *    这里不参与任何记账写路径。
 *
 * 为什么不用 `Number(amount) * Number(rate)`：
 *   0.1 + 0.2 那套老问题会在「20.85 × 368.00」这类换算上直接露头，
 *   界面显示 7672.800000000001 比显示错误更让人不信任。所以这里用
 *   BigInt 定点运算，内部统一 12 位小数（覆盖 DECIMAL(18,8) 的汇率）。
 */

/**
 * 计算 10^n（BigInt）。
 * 严禁使用 `10n ** BigInt(n)`：Taro/Babel 会把 `**` 降级为 `Math.pow(10n, ...)`，
 * 在小程序运行时直接抛出 TypeError 导致 common.js 启动崩溃白屏。
 */
function pow10(n: number): bigint {
  let result = 1n;
  for (let i = 0; i < n; i++) {
    result *= 10n;
  }
  return result;
}

/** 内部运算精度（小数位） */
const SCALE = 12;
const SCALE_DIGITS = pow10(SCALE);

/**
 * 币种小数位。
 * 与后端 `common/fx/amount.ts` 的 DEFAULT_MINOR_UNIT 对齐；
 * 差异点：后端遇未知币种**抛错**（怕系统性偏差），前端只展示、不落库，
 * 故回落 2 位 —— 抛错会让整块 UI 白屏，代价不成比例。
 */
const MINOR_UNIT: Record<string, number> = {
  CNY: 2,
  USD: 2,
  EUR: 2,
  GBP: 2,
  HKD: 2,
  SGD: 2,
  AUD: 2,
  THB: 2,
  MYR: 2,
  TWD: 2,
  JPY: 0,
  KRW: 0,
  VND: 0,
  BHD: 3,
  KWD: 3,
};

export function minorUnitOf(currency: string): number {
  return MINOR_UNIT[currency.toUpperCase()] ?? 2;
}

/** 常用花销币种配置（CNY 默认首位，后接家庭出行高频外币） */
export interface CurrencyOption {
  /** ISO 4217 三位代码 */
  code: string;
  /** 面向家庭长辈与孩子的简体中文称呼 */
  name: string;
  /** 展示前缀符号（外币区分于人民币 ¥，避免混看） */
  symbol: string;
  /** 选择器可读标签，如「日元（JPY）」 */
  label: string;
}

export const EXPENSE_CURRENCIES: readonly CurrencyOption[] = [
  { code: 'CNY', name: '人民币', symbol: '¥', label: '人民币（CNY）' },
  { code: 'JPY', name: '日元', symbol: 'JP¥', label: '日元（JPY）' },
  { code: 'USD', name: '美元', symbol: 'US$', label: '美元（USD）' },
  { code: 'HKD', name: '港币', symbol: 'HK$', label: '港币（HKD）' },
  { code: 'EUR', name: '欧元', symbol: '€', label: '欧元（EUR）' },
  { code: 'MYR', name: '林吉特', symbol: 'RM', label: '林吉特（MYR）' },
  { code: 'THB', name: '泰铢', symbol: '฿', label: '泰铢（THB）' },
  { code: 'SGD', name: '新加坡元', symbol: 'S$', label: '新加坡元（SGD）' },
  { code: 'GBP', name: '英镑', symbol: '£', label: '英镑（GBP）' },
  { code: 'KRW', name: '韩元', symbol: '₩', label: '韩元（KRW）' },
  { code: 'AUD', name: '澳元', symbol: 'A$', label: '澳元（AUD）' },
] as const;

const CURRENCY_MAP = new Map<string, CurrencyOption>(EXPENSE_CURRENCIES.map((c) => [c.code, c]));

/** 根据币种代码获取展示元信息；未知代码兜底为代码本身 */
export function getCurrencyOption(currency: string): CurrencyOption {
  const code = (currency || 'CNY').trim().toUpperCase() || 'CNY';
  return (
    CURRENCY_MAP.get(code) ?? {
      code,
      name: code,
      symbol: `${code} `,
      label: code,
    }
  );
}

/** 十进制字符串 → 指定精度的定点整数（超出的位数四舍五入） */
function parseFixed(input: string, digits: number): bigint {
  const text = input.trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) {
    throw new Error(`金额 / 汇率格式非法：${input}`);
  }
  const negative = text.startsWith('-');
  const body = negative ? text.slice(1) : text;
  const [intPart = '0', fracPart = ''] = body.split('.');
  const frac = (fracPart + '0'.repeat(digits)).slice(0, digits);
  const value = BigInt(intPart) * pow10(digits) + BigInt(frac === '' ? '0' : frac);
  return negative ? -value : value;
}

/** 定点整数 → 十进制字符串（保留固定小数位） */
function formatFixed(value: bigint, digits: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = pow10(digits);
  const intPart = abs / base;
  const fracPart = abs % base;
  const frac = digits === 0 ? '' : `.${fracPart.toString().padStart(digits, '0')}`;
  return `${negative ? '-' : ''}${intPart.toString()}${frac}`;
}

/** 正数除法四舍五入（ROUND_HALF_UP），与后端 decimal.js 配置一致 */
function divRound(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error('除数必须为正');
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const quotient = abs / denominator;
  const remainder = abs % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

/** 把 12 位定点值按目标币种精度输出 */
function toCurrencyString(value12: bigint, currency: string): string {
  const digits = minorUnitOf(currency);
  const scaled = divRound(value12, pow10(SCALE - digits));
  return formatFixed(scaled, digits);
}

/**
 * 基准币（人民币）→ 外币。
 *
 * @param amount 人民币金额，如 "368.00"
 * @param rate   `1 base = rate quote`
 * @param currency 外币代码（决定结果小数位，如 JPY 为 0 位）
 *
 * @example cnyToForeign('368.00', '20.85000000', 'JPY') // '7672'
 */
export function cnyToForeign(amount: string, rate: string, currency: string): string {
  const a = parseFixed(amount, SCALE);
  const r = parseFixed(rate, SCALE);
  if (r <= 0n) throw new Error(`汇率必须大于 0：${rate}`);
  return toCurrencyString(divRound(a * r, SCALE_DIGITS), currency);
}

/**
 * 外币 → 基准币（人民币）。
 *
 * 不需要传外币代码：入参按字符串精确解析（不做币种精度截断），
 * 输出固定人民币 2 位小数。外币精度只影响「能输入几位」，
 * 那是输入控件的事，不该在这一层静默截断用户填的值。
 *
 * @param amount 外币金额，如 "7672"
 * @param rate   `1 base = rate quote`
 *
 * @example foreignToCny('7672', '20.85000000') // '368.01'
 */
export function foreignToCny(amount: string, rate: string): string {
  const a = parseFixed(amount, SCALE);
  const r = parseFixed(rate, SCALE);
  if (r <= 0n) throw new Error(`汇率必须大于 0：${rate}`);
  return toCurrencyString(divRound(a * SCALE_DIGITS, r), 'CNY');
}

/** 汇率展示：去掉尾随零，最多 4 位（"20.85000000" → "20.85"） */
export function formatRate(rate: string): string {
  const [intPart = '0', fracPart = ''] = rate.split('.');
  const frac = fracPart.slice(0, 4).replace(/0+$/, '');
  return frac === '' ? intPart : `${intPart}.${frac}`;
}

/** 本地时区的今天（YYYY-MM-DD）—— 与后端 rateDate 口径一致 */
export function todayLocal(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 最小货币单位整数字符串 → 主单位十进制字符串（按币种小数位精确转换）。
 *
 * 例：`minorToAmount('12000', 'JPY') -> '12000'`，
 * `minorToAmount('56000', 'CNY') -> '560.00'`。
 */
export function minorToAmount(minor: string | number | bigint, currency: string): string {
  const digits = minorUnitOf(currency);
  const raw = typeof minor === 'bigint' ? minor.toString() : String(minor).trim();
  if (/^-?\d+$/.test(raw)) {
    return formatFixed(BigInt(raw), digits);
  }
  const parsed = Number(raw);
  if (Number.isFinite(parsed)) {
    return parsed.toFixed(digits);
  }
  return formatFixed(0n, digits);
}

/** 按币种精度与千分位格式化数字部分（如 12000 JPY → "12,000"，560 CNY → "560.00"） */
export function formatAmountNumber(amount: string, currency: string): string {
  const text = amount.trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return text;
  const fixed = toCurrencyString(parseFixed(text, SCALE), currency);
  const negative = fixed.startsWith('-');
  const body = negative ? fixed.slice(1) : fixed;
  const [intPart = '0', fracPart] = body.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}${fracPart !== undefined ? `.${fracPart}` : ''}`;
}

/** 格式化带原币符号的金额（如 "¥368.00"、"JP¥12,000"、"US$85.50"） */
export function formatCurrencyAmount(amount: string, currency: string): string {
  const opt = getCurrencyOption(currency);
  return `${opt.symbol}${formatAmountNumber(amount, opt.code)}`;
}

export interface FormattedExpenseAmounts {
  isForeign: boolean;
  /** 主展示金额（人民币为 ¥xx.xx，外币为原币符号金额如 JP¥12,000） */
  primary: string;
  /** 外币折合人民币文案（如「约 ¥560.00」；汇率缺失时为「暂未折算人民币」） */
  secondary?: string;
  /** 外币缺少人民币折算额时为 true（绝不静默按 1:1 填充） */
  pendingRate: boolean;
}

/** 生成花销列表行所需的单币 / 双币展示文案 */
export function formatExpenseAmounts(expense: {
  amount: string;
  currency?: string;
  amountCny?: string;
}): FormattedExpenseAmounts {
  const currency = (expense.currency ?? 'CNY').trim().toUpperCase() || 'CNY';
  const primary = formatCurrencyAmount(expense.amount, currency);
  if (currency === 'CNY') {
    return { isForeign: false, primary, pendingRate: false };
  }
  const cny = expense.amountCny?.trim();
  if (cny !== undefined && cny !== '' && /^\d+(\.\d+)?$/.test(cny)) {
    return {
      isForeign: true,
      primary,
      secondary: `约 ${formatCurrencyAmount(cny, 'CNY')}`,
      pendingRate: false,
    };
  }
  return {
    isForeign: true,
    primary,
    secondary: '暂未折算人民币',
    pendingRate: true,
  };
}

/** 校验用户输入的手动汇率（正数、最多 8 位小数；方向：1 人民币 = rate 原币） */
export function isPositiveRate(input: string): boolean {
  const t = input.trim();
  if (!/^\d+(\.\d{1,8})?$/.test(t)) return false;
  return Number(t) > 0;
}

export type ExpenseCnyPreview =
  | { status: 'same_currency'; amountCny?: string }
  | {
      status: 'ready';
      source: 'AUTO' | 'MANUAL';
      effectiveRate: string;
      amountCny?: string;
    }
  | { status: 'invalid_manual_rate'; message: string }
  | { status: 'loading'; message: string }
  | { status: 'missing_rate'; message: string };

/**
 * 计算花销表单的实时折合人民币预览。
 *
 * 铁律：当参考汇率暂缺且未填写手动汇率时，绝不静默回退 1:1，
 * 返回 `missing_rate` 状态与口语化提示语。
 */
export function previewExpenseCny(args: {
  amount: string;
  currency: string;
  autoRate?: string;
  manualRate?: string;
  rateLoading?: boolean;
}): ExpenseCnyPreview {
  const currency = (args.currency || 'CNY').trim().toUpperCase() || 'CNY';
  const amount = args.amount.trim();
  const hasValidAmount = /^\d+(\.\d+)?$/.test(amount);

  if (currency === 'CNY') {
    return {
      status: 'same_currency',
      ...(hasValidAmount ? { amountCny: formatAmountNumber(amount, 'CNY') } : {}),
    };
  }

  const manual = (args.manualRate ?? '').trim();
  if (manual !== '') {
    if (!isPositiveRate(manual)) {
      return {
        status: 'invalid_manual_rate',
        message: '汇率要填大于 0 的数字，最多 8 位小数，如 20.85',
      };
    }
    return {
      status: 'ready',
      source: 'MANUAL',
      effectiveRate: manual,
      ...(hasValidAmount ? { amountCny: foreignToCny(amount, manual) } : {}),
    };
  }

  const auto = (args.autoRate ?? '').trim();
  if (auto !== '' && isPositiveRate(auto)) {
    return {
      status: 'ready',
      source: 'AUTO',
      effectiveRate: auto,
      ...(hasValidAmount ? { amountCny: foreignToCny(amount, auto) } : {}),
    };
  }

  if (args.rateLoading === true) {
    return { status: 'loading', message: '正在查询当日参考汇率…' };
  }

  return {
    status: 'missing_rate',
    message: '暂无当日参考汇率，请先手动填写汇率后再保存（不会按 1:1 折算）',
  };
}
