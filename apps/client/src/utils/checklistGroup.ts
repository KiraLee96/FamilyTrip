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
export const CUSTOM_PACK_SECTION_KEY = '__custom__';
export const CUSTOM_PACK_SECTION_TITLE = '本次额外携带';
export const FALLBACK_TEMPLATE_TITLE = '引用的清单';

export interface ChecklistGroup<T> {
  category: string;
  items: T[];
}

export interface PackListSection<T> {
  /** 唯一键：templateId 或 CUSTOM_PACK_SECTION_KEY */
  key: string;
  /** 来源：从长期清单引用 / 本次行程手动添加 */
  source: 'TEMPLATE' | 'CUSTOM';
  templateId?: string;
  /** 区块标题：清单名 或「本次额外携带」 */
  title: string;
  /** 仅引用清单有意义：SHARED / PERSONAL */
  scope?: 'SHARED' | 'PERSONAL';
  /** 本区块内的原始条目 */
  items: T[];
  /** 本区块内是否存在已分类条目（全未分类时平铺展示，不硬塞「未分类」标题） */
  hasGroups: boolean;
  /** 按 category 排好序的子分组 */
  groups: Array<ChecklistGroup<T>>;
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

/**
 * 把行程的「要带的东西」按来源清单分组：
 *   · 每个被引用的长期清单（templateId 非空）独立成一个区块，保留清单名与内部物品分类；
 *   · 本次手动添加的物品（templateId 为空）归到「本次额外携带」区块排在最后。
 */
export function groupPackItemsByTemplate<
  T extends {
    templateId?: string;
    templateName?: string;
    category?: string;
    scope?: 'SHARED' | 'PERSONAL';
  },
>(items: T[], templateNameLookup?: Record<string, string>): Array<PackListSection<T>> {
  const tplBuckets = new Map<
    string,
    { title: string; scope?: 'SHARED' | 'PERSONAL'; items: T[] }
  >();
  const customItems: T[] = [];

  for (const it of items) {
    const tid = it.templateId;
    if (tid !== undefined && tid !== '') {
      const existing = tplBuckets.get(tid);
      if (existing) {
        existing.items.push(it);
      } else {
        const title =
          (it.templateName !== undefined && it.templateName !== '' ? it.templateName : undefined) ??
          (templateNameLookup?.[tid] !== undefined && templateNameLookup[tid] !== ''
            ? templateNameLookup[tid]
            : undefined) ??
          FALLBACK_TEMPLATE_TITLE;
        tplBuckets.set(tid, { title, scope: it.scope, items: [it] });
      }
    } else {
      customItems.push(it);
    }
  }

  const buildSection = (
    key: string,
    source: 'TEMPLATE' | 'CUSTOM',
    title: string,
    rows: T[],
    templateId?: string,
    scope?: 'SHARED' | 'PERSONAL',
  ): PackListSection<T> => ({
    key,
    source,
    ...(templateId !== undefined ? { templateId } : {}),
    ...(scope !== undefined ? { scope } : {}),
    title,
    items: rows,
    hasGroups: rows.some((r) => r.category !== undefined && r.category !== ''),
    groups: groupChecklistItems(rows),
  });

  const sections: Array<PackListSection<T>> = [];
  for (const [tid, bucket] of tplBuckets.entries()) {
    sections.push(buildSection(tid, 'TEMPLATE', bucket.title, bucket.items, tid, bucket.scope));
  }
  if (customItems.length > 0) {
    sections.push(
      buildSection(CUSTOM_PACK_SECTION_KEY, 'CUSTOM', CUSTOM_PACK_SECTION_TITLE, customItems),
    );
  }
  return sections;
}
