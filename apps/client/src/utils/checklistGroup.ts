/**
 * 清单条目分组（按 category）
 * ============================================================================
 * 长期清单（ChecklistPanel）与行程清单（TripDetailPage 的清单 tab）共用同一套
 * 分组口径（issue #32）：
 *   · 顺序：先 ITEM_CATEGORIES 的既定顺序，再自定义分组（按首次出现），
 *     「未分类」垫底；
 *   · 没有 category / 空串 → 归到「未分类」；
 *   · 保留原始下标 `idx`（由调用方先摊平），避免分组打乱顺序后「删错条目」。
 *
 * 🔴 这是纯函数，不依赖 React / Taro，单测直接锁顺序与归组。
 */

import { ITEM_CATEGORIES } from './constants';

export const UNCATEGORIZED = '未分类';

export interface ChecklistGroup<T> {
  category: string;
  items: T[];
}

/** 把条目按 category 分组并排好序（不改动传入数组） */
export function groupChecklistItems<T extends { category?: string }>(
  items: T[],
): Array<ChecklistGroup<T>> {
  const map = new Map<string, T[]>();
  for (const it of items) {
    const key = it.category === undefined || it.category === '' ? UNCATEGORIZED : it.category;
    const arr = map.get(key);
    if (arr) arr.push(it);
    else map.set(key, [it]);
  }

  const rank = (k: string): number => {
    if (k === UNCATEGORIZED) return 999;
    const i = ITEM_CATEGORIES.indexOf(k as (typeof ITEM_CATEGORIES)[number]);
    // 自定义分组排在预设之后、未分类之前
    return i >= 0 ? i : 100;
  };

  return [...map.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([category, grouped]) => ({ category, items: grouped }));
}
