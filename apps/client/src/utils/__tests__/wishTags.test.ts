/**
 * 心愿标签编解码单测
 */

import { describe, expect, it } from 'vitest';

import {
  PRESET_WISH_TAGS,
  decodeWishDescription,
  encodeWishDescription,
  normalizeWishTags,
} from '../wishTags';

describe('wishTags · 标签清洗与 description 编解码', () => {
  it('内置常用预设标签包含亲子、海边、美食、长假、自然风光、城市漫步', () => {
    expect(PRESET_WISH_TAGS).toEqual(['海边', '亲子', '美食', '长假', '自然风光', '城市漫步']);
  });

  it('normalizeWishTags 去重、去空白并保留原有顺序', () => {
    expect(normalizeWishTags([' 海边 ', '', '亲子', '海边', '  ', '美食'])).toEqual([
      '海边',
      '亲子',
      '美食',
    ]);
  });

  it('encodeWishDescription 与 decodeWishDescription 往返可逆', () => {
    const encoded = encodeWishDescription('退潮时去，提前查潮汐表', ['亲子', '海边']);
    expect(encoded).toBe('退潮时去，提前查潮汐表\n[标签：亲子、海边]');

    expect(decodeWishDescription(encoded)).toEqual({
      note: '退潮时去，提前查潮汐表',
      tags: ['亲子', '海边'],
    });
  });

  it('只有标签没有说明时仅编码标签行且解码不产生空 note', () => {
    const encoded = encodeWishDescription('', ['美食', '城市漫步']);
    expect(encoded).toBe('[标签：美食、城市漫步]');
    expect(decodeWishDescription(encoded)).toEqual({
      tags: ['美食', '城市漫步'],
    });
  });

  it('没有标签时保持纯说明原样，不附加标签行', () => {
    expect(encodeWishDescription('博多一风堂', [])).toBe('博多一风堂');
    expect(decodeWishDescription('博多一风堂')).toEqual({ note: '博多一风堂' });
  });

  it('说明和标签都为空时返回 undefined', () => {
    expect(encodeWishDescription('   ', [])).toBeUndefined();
    expect(decodeWishDescription('')).toEqual({});
    expect(decodeWishDescription(null)).toEqual({});
  });

  it('编码时若 note 意外残留旧标签尾行，自动剥离避免重复叠加', () => {
    const encoded = encodeWishDescription('去青岛\n[标签：旧标签]', ['海边']);
    expect(encoded).toBe('去青岛\n[标签：海边]');
  });
});
