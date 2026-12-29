/**
 * 回忆长图核心纯逻辑单测
 * ============================================================================
 * 覆盖：
 *   1. projectRoutePoints：有经纬度归一化 / 单点 / 坐标重合 / 无经纬度 S 形降级 / 混合插值
 *   2. autoAssignStopPhotos：同日优先配对 + 跨日补齐 + 保留已有选图
 *   3. estimateMemoryPosterHeight：行程回忆与照片回忆两种模式的高度估算与上下限
 *   4. drawMemoryPoster：两种模式的绘制指令调用与缺图优雅降级
 */

import { describe, expect, it } from 'vitest';

import {
  MAX_MEMORY_PHOTOS,
  MAX_MEMORY_STOPS,
  autoAssignStopPhotos,
  drawMemoryPoster,
  estimateMemoryPosterHeight,
  projectRoutePoints,
  type MemoryPhotoItem,
  type MemoryPosterData,
  type MemoryPosterPainter,
  type MemoryStopInput,
} from '../memoryPoster';

function createSpyPainter(): MemoryPosterPainter & {
  texts: string[];
  images: Array<{ x: number; y: number; w: number; h: number }>;
  curves: number;
  circles: number;
  roundRects: number;
} {
  const texts: string[] = [];
  const images: Array<{ x: number; y: number; w: number; h: number }> = [];
  let curves = 0;
  let circles = 0;
  let roundRects = 0;

  const p = {
    rect: () => undefined,
    roundRect: () => {
      roundRects += 1;
    },
    circle: () => {
      circles += 1;
    },
    line: () => undefined,
    curve: () => {
      curves += 1;
    },
    text: (content: string) => {
      texts.push(content);
    },
    measure: (content: string, size: number) => content.length * size,
    image: (_img: unknown, x: number, y: number, w: number, h: number) => {
      images.push({ x, y, w, h });
    },
  } as unknown as MemoryPosterPainter & {
    texts: string[];
    images: Array<{ x: number; y: number; w: number; h: number }>;
    curves: number;
    circles: number;
    roundRects: number;
  };

  Object.defineProperty(p, 'texts', { get: () => texts });
  Object.defineProperty(p, 'images', { get: () => images });
  Object.defineProperty(p, 'curves', { get: () => curves });
  Object.defineProperty(p, 'circles', { get: () => circles });
  Object.defineProperty(p, 'roundRects', { get: () => roundRects });
  return p;
}

describe('projectRoutePoints · 路线坐标投影', () => {
  it('空数组直接返回空列表', () => {
    expect(projectRoutePoints([])).toEqual([]);
  });

  it('有真实经纬度时按西→东(x增大)、北→南(y增大)归一化映射', () => {
    const stops: MemoryStopInput[] = [
      { id: 'sw', date: '2026-10-01', title: '西南点', lat: 30.0, lng: 104.0 },
      { id: 'ne', date: '2026-10-02', title: '东北点', lat: 36.0, lng: 120.0 },
    ];
    const pts = projectRoutePoints(stops, { width: 600, height: 300, padX: 50, padY: 50 });
    expect(pts).toHaveLength(2);
    expect(pts[0]!.hasCoords).toBe(true);
    expect(pts[1]!.hasCoords).toBe(true);
    // 东北点更靠东（x 更大）且更靠北（y 更小）
    expect(pts[1]!.x).toBeGreaterThan(pts[0]!.x);
    expect(pts[1]!.y).toBeLessThan(pts[0]!.y);
  });

  it('单个带经纬度节点居中放置，不出现 NaN', () => {
    const pts = projectRoutePoints(
      [{ id: 'only', date: '2026-10-01', title: '栈桥', lat: 36.06, lng: 120.32 }],
      { width: 600, height: 300, padX: 50, padY: 50 },
    );
    expect(pts).toHaveLength(1);
    expect(pts[0]!.hasCoords).toBe(true);
    expect(pts[0]!.x).toBe(300);
    expect(pts[0]!.y).toBe(150);
  });

  it('多个节点经纬度完全相同时平滑展开避免重叠', () => {
    const stops: MemoryStopInput[] = [
      { id: '1', date: '2026-10-01', title: 'A', lat: 36.06, lng: 120.32 },
      { id: '2', date: '2026-10-01', title: 'B', lat: 36.06, lng: 120.32 },
      { id: '3', date: '2026-10-01', title: 'C', lat: 36.06, lng: 120.32 },
    ];
    const pts = projectRoutePoints(stops, { width: 600, height: 300, padX: 50, padY: 50 });
    expect(pts[0]!.x).not.toBe(pts[1]!.x);
    expect(pts[1]!.x).not.toBe(pts[2]!.x);
  });

  it('无经纬度时降级为 S 形蛇形路线布局且站点互不重叠', () => {
    const stops: MemoryStopInput[] = Array.from({ length: 6 }, (_, i) => ({
      id: `s${i + 1}`,
      date: '2026-10-01',
      title: `景点 ${i + 1}`,
    }));
    const pts = projectRoutePoints(stops, { width: 600, height: 360, padX: 50, padY: 40 });
    expect(pts).toHaveLength(6);
    expect(pts.every((p) => !p.hasCoords)).toBe(true);
    // 第一行 1->3 从左往右，第二行 4->6 蛇形折返从右往左
    expect(pts[2]!.x).toBeGreaterThan(pts[0]!.x);
    expect(pts[3]!.x).toBeGreaterThan(pts[5]!.x);
    expect(pts[3]!.y).toBeGreaterThan(pts[0]!.y);
  });

  it('部分节点缺失经纬度时对缺坐标节点做连贯插值', () => {
    const stops: MemoryStopInput[] = [
      { id: 'a', date: '2026-10-01', title: '起点', lat: 30, lng: 100 },
      { id: 'b', date: '2026-10-01', title: '途经无坐标' },
      { id: 'c', date: '2026-10-01', title: '终点', lat: 40, lng: 120 },
    ];
    const pts = projectRoutePoints(stops, { width: 600, height: 300, padX: 50, padY: 50 });
    expect(pts[0]!.hasCoords).toBe(true);
    expect(pts[1]!.hasCoords).toBe(false);
    expect(pts[2]!.hasCoords).toBe(true);
    expect(pts[1]!.x).toBeGreaterThan(pts[0]!.x);
    expect(pts[1]!.x).toBeLessThan(pts[2]!.x);
  });
});

describe('autoAssignStopPhotos · 自动配对照片', () => {
  it('优先匹配同日照片，且尽量不重复分配', () => {
    const stops: MemoryStopInput[] = [
      { id: 's1', date: '2026-10-01', title: 'Day1' },
      { id: 's2', date: '2026-10-02', title: 'Day2' },
      { id: 's3', date: '2026-10-03', title: 'Day3' },
    ];
    const photos: MemoryPhotoItem[] = [
      { id: 'p-d2', url: 'u2', createdAt: '2026-10-02T10:00:00Z' },
      { id: 'p-d1', url: 'u1', createdAt: '2026-10-01T09:00:00Z' },
      { id: 'p-other', url: 'u3', createdAt: '2026-10-05T12:00:00Z' },
    ];
    const assigned = autoAssignStopPhotos(stops, photos);
    expect(assigned).toEqual({
      s1: 'p-d1',
      s2: 'p-d2',
      s3: 'p-other',
    });
  });

  it('保留站点已手动选定的有效照片，照片不足时用完即止', () => {
    const stops: MemoryStopInput[] = [
      { id: 's1', date: '2026-10-01', title: 'A', photoId: 'p2' },
      { id: 's2', date: '2026-10-02', title: 'B' },
      { id: 's3', date: '2026-10-03', title: 'C' },
    ];
    const photos: MemoryPhotoItem[] = [
      { id: 'p1', url: 'u1' },
      { id: 'p2', url: 'u2' },
    ];
    const assigned = autoAssignStopPhotos(stops, photos);
    expect(assigned).toEqual({
      s1: 'p2',
      s2: 'p1',
    });
  });
});

describe('estimateMemoryPosterHeight · 高度估算', () => {
  it('行程回忆模式随站点增多及配图增高，并保持在合理上下界内', () => {
    const emptyH = estimateMemoryPosterHeight({
      mode: 'route',
      title: '青岛行',
      dateText: '2026-10-01',
      stops: [],
      generatedAt: '生成于 10月06日',
    });
    expect(emptyH).toBeGreaterThanOrEqual(960);

    const noPhotoH = estimateMemoryPosterHeight({
      mode: 'route',
      title: '青岛行',
      dateText: '2026-10-01',
      stops: Array.from({ length: 6 }, (_, i) => ({
        id: `${i}`,
        date: '2026-10-01',
        title: `站${i}`,
      })),
      generatedAt: '生成于 10月06日',
    });
    const withPhotoH = estimateMemoryPosterHeight({
      mode: 'route',
      title: '青岛行',
      dateText: '2026-10-01',
      stops: Array.from({ length: 6 }, (_, i) => ({
        id: `${i}`,
        date: '2026-10-01',
        title: `站${i}`,
        photoUrl: 'https://example.com/a.jpg',
      })),
      generatedAt: '生成于 10月06日',
    });
    expect(withPhotoH).toBeGreaterThan(noPhotoH);

    const hugeH = estimateMemoryPosterHeight({
      mode: 'route',
      title: '长途旅行',
      dateText: '2026-10-01',
      stops: Array.from({ length: MAX_MEMORY_STOPS + 15 }, (_, i) => ({
        id: `${i}`,
        date: '2026-10-01',
        title: `站${i}`,
        photoUrl: 'https://example.com/a.jpg',
      })),
      generatedAt: '生成于 10月06日',
    });
    expect(hugeH).toBeLessThanOrEqual(6000);
  });

  it('照片回忆模式随精选照片增加而增高', () => {
    const h0 = estimateMemoryPosterHeight({
      mode: 'photo',
      title: '相册',
      dateText: '2026-10-01',
      photos: [],
      generatedAt: '生成于 10月06日',
    });
    const h1 = estimateMemoryPosterHeight({
      mode: 'photo',
      title: '相册',
      dateText: '2026-10-01',
      photos: [{ id: '1', url: 'u1' }],
      generatedAt: '生成于 10月06日',
    });
    const h9 = estimateMemoryPosterHeight({
      mode: 'photo',
      title: '相册',
      dateText: '2026-10-01',
      quote: '吹过海风的一周',
      photos: Array.from({ length: MAX_MEMORY_PHOTOS }, (_, i) => ({
        id: `${i}`,
        url: `u${i}`,
      })),
      generatedAt: '生成于 10月06日',
    });
    expect(h0).toBeGreaterThanOrEqual(760);
    expect(h1).toBeGreaterThan(h0);
    expect(h9).toBeGreaterThan(h1);

    const h1LongQuote = estimateMemoryPosterHeight({
      mode: 'photo',
      title: '一家三口海边慢游长长回忆标题',
      dateText: '2026-10-01 ~ 2026-10-05',
      destText: '青岛 · 栈桥 · 八大关',
      quote: '海风吹过耳边，长辈走走歇歇都很轻松，下次还要一起出门看海看日落',
      photos: [{ id: '1', url: 'u1' }],
      generatedAt: '生成于 10月06日',
    });
    expect(h1LongQuote).toBeGreaterThanOrEqual(h1 + 139);
  });
});

describe('drawMemoryPoster · 绘制指令与降级', () => {
  it('行程回忆模式绘制路线曲线、序号节点、地点及已加载的照片', () => {
    const painter = createSpyPainter();
    const data: MemoryPosterData = {
      mode: 'route',
      title: '全家去青岛',
      dateText: '2026-10-01 ~ 2026-10-04',
      destText: '青岛 · 栈桥',
      stops: [
        {
          id: '1',
          date: '2026-10-01',
          title: '栈桥看海鸥',
          location: '栈桥',
          lat: 36.06,
          lng: 120.32,
          photoUrl: 'https://img/1.jpg',
        },
        {
          id: '2',
          date: '2026-10-02',
          title: '八大关散步',
          location: '八大关',
          lat: 36.05,
          lng: 120.35,
          photoUrl: 'https://img/missing.jpg',
        },
      ],
      generatedAt: '生成于 10月05日',
    };

    const usedH = drawMemoryPoster(painter, data, {
      'https://img/1.jpg': { mockImg: true },
    });

    expect(usedH).toBeGreaterThan(0);
    const allTexts = painter.texts.join('|');
    expect(allTexts).toContain('旅行路线回忆');
    expect(allTexts).toContain('全家去青岛');
    expect(allTexts).toContain('路线与瞬间');
    expect(allTexts).toContain('栈桥看海鸥');
    expect(allTexts).toContain('八大关散步');
    expect(painter.curves).toBeGreaterThan(0);
    expect(painter.circles).toBeGreaterThan(0);
    // 图1成功加载会画在地图贴片 + 时间线列表（2处），缺失图不抛错不画破图
    expect(painter.images.length).toBe(2);
  });

  it('照片回忆模式绘制封面与网格，缺图时优雅占位不报错', () => {
    const painter = createSpyPainter();
    const data: MemoryPosterData = {
      mode: 'photo',
      title: '国庆海边记忆',
      dateText: '2026-10-01 ~ 2026-10-04',
      quote: '吹过海风的一周，大家都开心',
      photos: [
        { id: 'p1', url: 'https://img/cover.jpg', createdAt: '2026-10-01T08:00:00Z' },
        { id: 'p2', url: 'https://img/2.jpg', createdAt: '2026-10-02T09:00:00Z' },
        { id: 'p3', url: 'https://img/broken.jpg', createdAt: '2026-10-03T10:00:00Z' },
      ],
      generatedAt: '生成于 10月05日',
    };

    const usedH = drawMemoryPoster(painter, data, {
      'https://img/cover.jpg': { mock: 1 },
      'https://img/2.jpg': { mock: 2 },
    });

    expect(usedH).toBeGreaterThan(0);
    const allTexts = painter.texts.join('|');
    expect(allTexts).toContain('精选照片回忆');
    expect(allTexts).toContain('国庆海边记忆');
    expect(allTexts).toContain('吹过海风的一周，大家都开心');
    expect(allTexts).toContain('01 · 封面记忆');
    expect(painter.images.length).toBe(2);
    expect(painter.roundRects).toBeGreaterThan(3);
  });
});
