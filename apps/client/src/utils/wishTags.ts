/**
 * 心愿标签编解码与预设标签工具
 * ============================================================================
 * 后端 `wish` 表仅持久化 `title` 与 `description`（无独立 `tags` 列）。
 * 为了在不改表结构的前提下让前后端严格对齐、真后端下刷新不丢标签：
 *   · 写入后端 `description` 时，将标签列表附加为末尾 `[标签：海边、亲子]`
 *   · 从后端 `description` 读取时，解析末尾标签行还原为 `{ note, tags }`
 *   · 无标签时保持 `description` 原样，不影响纯文本说明的既有调用与测试
 */

/** 心愿池常用预设标签（面向家庭出游场景） */
export const PRESET_WISH_TAGS = ['海边', '亲子', '美食', '长假', '自然风光', '城市漫步'] as const;

const TAG_LINE_RE = /(?:^|\r?\n)\[标签[:：]\s*([^\]]*)\]\s*$/;

/** 清洗并去重标签列表（去空白、去重保序） */
export function normalizeWishTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw.trim();
    if (clean === '' || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * 从后端 `description` 文本拆解出纯说明 `note` 与标签数组 `tags`。
 * 未包含 `[标签：...]` 尾行时，原样返回 trim 后的 `note`（`tags` 为 undefined）。
 */
export function decodeWishDescription(rawDescription?: string | null): {
  note?: string;
  tags?: string[];
} {
  if (rawDescription === null || rawDescription === undefined) return {};
  const text = rawDescription.trim();
  if (text === '') return {};

  const match = TAG_LINE_RE.exec(text);
  if (!match) {
    return { note: text };
  }

  const before = text.slice(0, match.index).trim();
  const parsedTags = normalizeWishTags((match[1] ?? '').split(/[、,，]+/));

  return {
    ...(before !== '' ? { note: before } : {}),
    ...(parsedTags.length > 0 ? { tags: parsedTags } : {}),
  };
}

/**
 * 将纯说明 `note` 与标签数组 `tags` 编码为后端 `description` 文本。
 * 标签为空时返回纯说明；两者皆空返回 `undefined`（用于后端传 null 清空）。
 */
export function encodeWishDescription(
  note?: string | null,
  tags?: readonly string[],
): string | undefined {
  // 若传入 note 意外带有旧尾行，先剥离避免重复叠加
  const stripped = decodeWishDescription(note).note ?? '';
  const cleanTags = normalizeWishTags(tags ?? []);

  if (cleanTags.length === 0) {
    return stripped !== '' ? stripped : undefined;
  }

  const tagLine = `[标签：${cleanTags.join('、')}]`;
  return stripped !== '' ? `${stripped}\n${tagLine}` : tagLine;
}
