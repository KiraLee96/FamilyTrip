/**
 * 回忆长图：路线投影 + 照片智能配对 + 手账画布绘制（纯逻辑，多端共用）
 * ============================================================================
 * 设计原则：
 *   1. 不导入 @tarojs/components 或任何运行时依赖，保证 Vitest 可直接在 Node 测完；
 *   2. 视觉延续全站米纸底 `#f5f0e4` + 深绿主色 `#1e5b45` 的温暖手账风格；
 *   3. 支持两种回忆形式：
 *      - `'route'`（行程回忆）：地图路线（真实经纬度归一化 / 无坐标 S 形手绘路线）+ 站点摘选照片 + 时间线卡片
 *      - `'photo'`（照片回忆）：顶部标题 + 自定义寄语 + 杂志风画册排版（首图大封面 + 双列相纸网格）
 *   4. 所有图片绘制通过 `loadedImages` 字典传入；图片未就绪或加载失败时优雅降级占位，绝不抛错卡死。
 */

/** 回忆形式：行程回忆（地图路线 + 景点照片） / 照片回忆（精选画册） */
export type MemoryMode = 'route' | 'photo';

/** 画布逻辑宽度（与 TripPoster 一致，主流 750 分享长图规格） */
export const MEMORY_POSTER_WIDTH = 750;

/** 单张行程回忆最多展示的站点数量（防止超长行程撑爆画布） */
export const MAX_MEMORY_STOPS = 24;

/** 照片回忆最多精选的照片张数 */
export const MAX_MEMORY_PHOTOS = 9;

const PAD = 44;
const CONTENT_W = MEMORY_POSTER_WIDTH - PAD * 2; // 662

/** 手账风色板（对齐 theme.css 的米纸与深绿主色） */
const C = {
  bg: '#f5f0e4',
  card: '#fbf7ec',
  cardBorder: '#e2dac6',
  mapBg: '#efe9d8',
  mapGrid: '#e3dcc9',
  mapRouteHalo: '#cfe0d5',
  title: '#1e3a2f',
  text: '#2c2c2c',
  sub: '#7a7263',
  accent: '#1e5b45',
  accentSoft: '#e4ecdf',
  warmGold: '#d48b35',
  line: '#ddd5c2',
  photoFrame: '#ffffff',
  photoPlaceholder: '#ebe3cf',
} as const;

const F = {
  badge: 18,
  title: 38,
  sub: 22,
  quote: 22,
  secTitle: 26,
  mapLabel: 17,
  stopTitle: 24,
  stopMeta: 19,
  caption: 18,
  brand: 20,
} as const;

/** 行程回忆站点输入 */
export interface MemoryStopInput {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  startTime?: string;
  endTime?: string;
  title: string;
  location?: string;
  lat?: number;
  lng?: number;
  /** 已摘选的照片 ID（可选） */
  photoId?: string;
  /** 已摘选的照片地址（可选） */
  photoUrl?: string;
}

/** 照片素材条目 */
export interface MemoryPhotoItem {
  id: string;
  url: string;
  createdAt?: string;
}

/** 投影盒子参数 */
export interface RouteProjectionBox {
  x?: number;
  y?: number;
  width: number;
  height: number;
  padX?: number;
  padY?: number;
}

/** 投影后的地图节点 */
export interface ProjectedRoutePoint {
  id: string;
  /** 1 起序号 */
  index: number;
  title: string;
  location?: string;
  date: string;
  timeText?: string;
  /** 归一化坐标 [0, 1]，可直接用于百分比布局 */
  nx: number;
  ny: number;
  /** 映射到指定盒子的像素坐标 */
  x: number;
  y: number;
  /** 该点是否使用真实经纬度参与投影 */
  hasCoords: boolean;
  photoUrl?: string;
}

/** 回忆海报绘制总数据 */
export interface MemoryPosterData {
  mode: MemoryMode;
  title: string;
  dateText: string;
  destText?: string;
  quote?: string;
  stops?: MemoryStopInput[];
  photos?: MemoryPhotoItem[];
  brand?: string;
  generatedAt: string;
}

/**
 * 统一绘制适配器：H5 Canvas 2D 与小程序 `<Canvas type="2d">` 共用一套绘制指令。
 */
export interface MemoryPosterPainter {
  rect(x: number, y: number, w: number, h: number, color: string): void;
  roundRect(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    fillColor: string,
    strokeColor?: string,
    strokeWidth?: number,
  ): void;
  circle(
    cx: number,
    cy: number,
    r: number,
    fillColor: string,
    strokeColor?: string,
    strokeWidth?: number,
  ): void;
  line(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    color: string,
    width: number,
    dash?: number[],
  ): void;
  curve(
    x1: number,
    y1: number,
    cx1: number,
    cy1: number,
    cx2: number,
    cy2: number,
    x2: number,
    y2: number,
    color: string,
    width: number,
    dash?: number[],
  ): void;
  text(
    content: string,
    x: number,
    y: number,
    opts: {
      size: number;
      color: string;
      bold?: boolean;
      align?: 'left' | 'center' | 'right';
    },
  ): void;
  measure(content: string, size: number, bold?: boolean): number;
  image(img: unknown, x: number, y: number, w: number, h: number, radius?: number): void;
}

/** 判断节点是否带有有效经纬度（排除缺失、NaN 及 (0,0) 占位坐标） */
function hasValidCoords(
  stop: MemoryStopInput,
): stop is MemoryStopInput & { lat: number; lng: number } {
  if (typeof stop.lat !== 'number' || typeof stop.lng !== 'number') return false;
  if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return false;
  if (Math.abs(stop.lat) < 1e-6 && Math.abs(stop.lng) < 1e-6) return false;
  return true;
}

/** 构造美观的 S 形 / 蛇形归一化坐标（无经纬度时降级使用） */
function serpentineNormalized(index: number, total: number): { nx: number; ny: number } {
  if (total <= 1) return { nx: 0.5, ny: 0.5 };
  if (total === 2) {
    return index === 0 ? { nx: 0.24, ny: 0.6 } : { nx: 0.76, ny: 0.38 };
  }
  if (total === 3) {
    const pts = [
      { nx: 0.16, ny: 0.66 },
      { nx: 0.5, ny: 0.32 },
      { nx: 0.84, ny: 0.58 },
    ];
    return pts[index]!;
  }
  const cols = 3;
  const rows = Math.ceil(total / cols);
  const row = Math.floor(index / cols);
  const colInRow = index % cols;
  // 奇数行反向走线，形成 S 形连续路线
  const visualCol = row % 2 === 1 ? cols - 1 - colInRow : colInRow;
  const colSlots = [0.16, 0.5, 0.84];
  // 如果是最后一行且不满 3 个，居中对齐一点让构图更稳
  const rowItemCount = row === rows - 1 ? total - row * cols : cols;
  let nx = colSlots[visualCol] ?? 0.5;
  if (rowItemCount === 1) {
    nx = 0.5;
  } else if (rowItemCount === 2) {
    const pairSlots = row % 2 === 1 ? [0.72, 0.28] : [0.28, 0.72];
    nx = pairSlots[colInRow] ?? 0.5;
  }
  const baseNy = rows === 1 ? 0.5 : 0.18 + (row / (rows - 1)) * 0.64;
  // 中间列稍微上下错开，增强手绘弧线感
  const wave = colInRow === 1 ? -0.05 : 0.02;
  const ny = Math.max(0.12, Math.min(0.88, baseNy + wave));
  return { nx, ny };
}

function formatStopTime(stop: MemoryStopInput): string | undefined {
  if (stop.startTime && stop.endTime) return `${stop.startTime}-${stop.endTime}`;
  return stop.startTime ?? stop.endTime ?? undefined;
}

/**
 * 把行程节点投影到地图画布坐标。
 * - 有真实经纬度：按经纬度包围盒归一化映射（西→东对应左→右，北→南对应上→下）；
 * - 若有节点坐标相同或部分节点缺失坐标：智能平滑展开/插值，确保路线连贯不重叠；
 * - 全部无经纬度：自动生成 S 形蛇形旅行路线图。
 */
export function projectRoutePoints(
  stops: MemoryStopInput[],
  box: RouteProjectionBox = { x: 0, y: 0, width: 654, height: 360, padX: 58, padY: 54 },
): ProjectedRoutePoint[] {
  if (stops.length === 0) return [];

  const bx = box.x ?? 0;
  const by = box.y ?? 0;
  const padX = box.padX ?? Math.min(64, box.width * 0.1);
  const padY = box.padY ?? Math.min(56, box.height * 0.15);
  const innerW = Math.max(1, box.width - padX * 2);
  const innerH = Math.max(1, box.height - padY * 2);

  const coordIndices: number[] = [];
  stops.forEach((s, i) => {
    if (hasValidCoords(s)) coordIndices.push(i);
  });

  const normalized: Array<{ nx: number; ny: number; hasCoords: boolean }> = stops.map(() => ({
    nx: 0.5,
    ny: 0.5,
    hasCoords: false,
  }));

  if (coordIndices.length === 0) {
    // 全部无经纬度：S 形蛇形布局
    stops.forEach((_, i) => {
      const p = serpentineNormalized(i, stops.length);
      normalized[i] = { nx: p.nx, ny: p.ny, hasCoords: false };
    });
  } else {
    const lats = coordIndices.map((idx) => stops[idx]!.lat!);
    const lngs = coordIndices.map((idx) => stops[idx]!.lng!);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    const spanLat = maxLat - minLat;
    const spanLng = maxLng - minLng;
    const collapsed = spanLat < 1e-5 && spanLng < 1e-5;

    if (collapsed) {
      // 单点或全部在同一坐标：如果只有 1 个点居中；多点围绕中心蛇形展开避免重叠
      stops.forEach((_, i) => {
        const p = stops.length === 1 ? { nx: 0.5, ny: 0.5 } : serpentineNormalized(i, stops.length);
        normalized[i] = { nx: p.nx, ny: p.ny, hasCoords: hasValidCoords(stops[i]!) };
      });
    } else {
      // 先映射所有有真实经纬度的点
      for (const idx of coordIndices) {
        const s = stops[idx]!;
        const nx = spanLng < 1e-5 ? 0.5 : (s.lng! - minLng) / spanLng;
        // 纬度越高越靠北（画布上方，y 越小）
        const ny = spanLat < 1e-5 ? 0.5 : 1 - (s.lat! - minLat) / spanLat;
        // 留一点边界余量，使归一化值落在 [0.06, 0.94] 内
        normalized[idx] = {
          nx: 0.06 + nx * 0.88,
          ny: 0.08 + ny * 0.84,
          hasCoords: true,
        };
      }

      // 若混有没有经纬度的点，按前后有坐标的点插值/顺延，保证整条路线不断裂
      for (let i = 0; i < stops.length; i += 1) {
        if (normalized[i]!.hasCoords) continue;
        let prevIdx = -1;
        for (let j = i - 1; j >= 0; j -= 1) {
          if (normalized[j]!.hasCoords) {
            prevIdx = j;
            break;
          }
        }
        let nextIdx = -1;
        for (let j = i + 1; j < stops.length; j += 1) {
          if (normalized[j]!.hasCoords) {
            nextIdx = j;
            break;
          }
        }
        if (prevIdx !== -1 && nextIdx !== -1) {
          const t = (i - prevIdx) / (nextIdx - prevIdx);
          normalized[i] = {
            nx: normalized[prevIdx]!.nx + (normalized[nextIdx]!.nx - normalized[prevIdx]!.nx) * t,
            ny: normalized[prevIdx]!.ny + (normalized[nextIdx]!.ny - normalized[prevIdx]!.ny) * t,
            hasCoords: false,
          };
        } else if (prevIdx !== -1) {
          const step = i - prevIdx;
          normalized[i] = {
            nx: Math.min(0.94, Math.max(0.06, normalized[prevIdx]!.nx + step * 0.08)),
            ny: Math.min(
              0.9,
              Math.max(0.1, normalized[prevIdx]!.ny + (step % 2 === 0 ? -0.06 : 0.06)),
            ),
            hasCoords: false,
          };
        } else if (nextIdx !== -1) {
          const step = nextIdx - i;
          normalized[i] = {
            nx: Math.min(0.94, Math.max(0.06, normalized[nextIdx]!.nx - step * 0.08)),
            ny: Math.min(
              0.9,
              Math.max(0.1, normalized[nextIdx]!.ny + (step % 2 === 0 ? 0.06 : -0.06)),
            ),
            hasCoords: false,
          };
        }
      }
    }
  }

  return stops.map((s, i) => {
    const n = normalized[i]!;
    const timeText = formatStopTime(s);
    return {
      id: s.id,
      index: i + 1,
      title: s.title,
      ...(s.location ? { location: s.location } : {}),
      date: s.date,
      ...(timeText ? { timeText } : {}),
      nx: n.nx,
      ny: n.ny,
      x: Math.round(bx + padX + n.nx * innerW),
      y: Math.round(by + padY + n.ny * innerH),
      hasCoords: n.hasCoords,
      ...(s.photoUrl ? { photoUrl: s.photoUrl } : {}),
    };
  });
}

/**
 * 为行程节点智能自动分配照片（返回 stopId -> photoId 映射）。
 * 规则：
 *   1. 若节点已指定且在照片库中存在，优先保留；
 *   2. 同日照片优先匹配同一天的行程节点（按 createdAt 前 10 位匹配 stop.date）；
 *   3. 其余节点按顺序从未使用过的照片池补充，优先铺满不重复。
 */
export function autoAssignStopPhotos(
  stops: MemoryStopInput[],
  photos: MemoryPhotoItem[],
): Record<string, string> {
  const validPhotos = photos.filter((p) => p.id !== '');
  if (stops.length === 0 || validPhotos.length === 0) return {};

  const photoMap = new Map(validPhotos.map((p) => [p.id, p]));
  const usedPhotoIds = new Set<string>();
  const result: Record<string, string> = {};

  // 1. 保留已有有效指派
  for (const s of stops) {
    if (s.photoId && photoMap.has(s.photoId) && !usedPhotoIds.has(s.photoId)) {
      result[s.id] = s.photoId;
      usedPhotoIds.add(s.photoId);
    }
  }

  // 2. 同日照片优先匹配
  for (const s of stops) {
    if (result[s.id]) continue;
    const sameDay = validPhotos.find(
      (p) => !usedPhotoIds.has(p.id) && p.createdAt?.slice(0, 10) === s.date,
    );
    if (sameDay) {
      result[s.id] = sameDay.id;
      usedPhotoIds.add(sameDay.id);
    }
  }

  // 3. 其余空节点按顺序使用剩余未分配的照片
  for (const s of stops) {
    if (result[s.id]) continue;
    const nextPhoto = validPhotos.find((p) => !usedPhotoIds.has(p.id));
    if (!nextPhoto) break;
    result[s.id] = nextPhoto.id;
    usedPhotoIds.add(nextPhoto.id);
  }

  return result;
}

/** 字符级折行（与 tripPoster 同口径，中英文混排不断裂） */
export function wrapMemoryText(
  painter: MemoryPosterPainter,
  content: string,
  maxWidth: number,
  size: number,
  bold = false,
): string[] {
  const text = (content ?? '').trim();
  if (text === '') return [''];
  const lines: string[] = [];
  let cur = '';
  for (const ch of text) {
    const next = cur + ch;
    if (painter.measure(next, size, bold) > maxWidth && cur !== '') {
      lines.push(cur);
      cur = ch;
    } else {
      cur = next;
    }
  }
  if (cur !== '') lines.push(cur);
  return lines;
}

/** 截断文本加省略号，保证标签不溢出地图边界 */
function ellipsize(
  painter: MemoryPosterPainter,
  content: string,
  maxWidth: number,
  size: number,
): string {
  const text = content.trim();
  if (painter.measure(text, size) <= maxWidth) return text;
  let cur = '';
  for (const ch of text) {
    if (painter.measure(`${cur}${ch}…`, size) > maxWidth) break;
    cur += ch;
  }
  return cur === '' ? text.slice(0, 1) : `${cur}…`;
}

/**
 * 估算回忆长图画布高度（绘制前定高用）。
 */
export function estimateMemoryPosterHeight(data: MemoryPosterData): number {
  const hasQuote = (data.quote ?? '').trim() !== '';
  const hasDest = (data.destText ?? '').trim() !== '';

  if (data.mode === 'route') {
    const head = 230 + (hasDest ? 36 : 0) + (hasQuote ? 86 : 0);
    const allStops = data.stops ?? [];
    const shownStops = allStops.slice(0, MAX_MEMORY_STOPS);
    const mapCardH = 448;
    let listH = 66; // 「路线与瞬间」标题栏
    if (shownStops.length === 0) {
      listH += 130;
    } else {
      for (const s of shownStops) {
        const hasPhoto = Boolean(s.photoUrl && s.photoUrl.trim() !== '');
        listH += hasPhoto ? 148 : 98;
      }
      if (allStops.length > MAX_MEMORY_STOPS) listH += 44;
    }
    const foot = 112;
    return Math.min(6000, Math.max(960, head + mapCardH + listH + foot));
  }

  // 照片回忆模式：按标题与寄语最多 2 行留足余量，避免 1 张图 + 长寄语时底部贴边
  const head = 268 + (hasDest ? 34 : 0) + (hasQuote ? 105 : 0);
  const photos = (data.photos ?? []).slice(0, MAX_MEMORY_PHOTOS);
  let galleryH = 0;
  if (photos.length === 0) {
    galleryH = 260;
  } else {
    // 首图封面大画框
    galleryH += 462;
    const restCount = photos.length - 1;
    const rows = Math.ceil(restCount / 2);
    galleryH += rows * 304;
  }
  const foot = 116;
  return Math.min(6000, Math.max(760, head + galleryH + foot));
}

/** 在指定位置绘制图片；若未加载到对应图片资源，则优雅降级为暖米色相纸占位块 */
function drawImageOrPlaceholder(
  painter: MemoryPosterPainter,
  loadedImages: Record<string, unknown>,
  url: string | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  placeholderLabel = '瞬间',
): void {
  const img = url ? loadedImages[url] : undefined;
  if (img !== undefined && img !== null) {
    painter.image(img, x, y, w, h, radius);
    return;
  }
  painter.roundRect(x, y, w, h, radius, C.photoPlaceholder, C.line, 1);
  painter.text(placeholderLabel, x + w / 2, y + h / 2 + 7, {
    size: 18,
    color: C.sub,
    align: 'center',
  });
}

/**
 * 绘制整张回忆长图。
 * @param painter 画布适配器
 * @param data 回忆长图数据
 * @param loadedImages 已加载好的图片资源字典（key 为图片 URL），缺失或加载失败的图自动降级不报错
 * @returns 实际使用高度
 */
export function drawMemoryPoster(
  painter: MemoryPosterPainter,
  data: MemoryPosterData,
  loadedImages: Record<string, unknown> = {},
): number {
  const H = estimateMemoryPosterHeight(data);

  // 米纸铺底
  painter.rect(0, 0, MEMORY_POSTER_WIDTH, H, C.bg);

  let y = PAD;

  // ── 顶部模式角标 + 装饰线 ──
  const badgeText = data.mode === 'route' ? '旅行路线回忆' : '精选照片回忆';
  const badgeW = painter.measure(badgeText, F.badge, true) + 28;
  painter.roundRect(PAD, y, badgeW, 34, 17, C.accentSoft);
  painter.text(badgeText, PAD + 14, y + 23, { size: F.badge, color: C.accent, bold: true });
  y += 56;

  // ── 主标题（最多 2 行）──
  const titleLines = wrapMemoryText(
    painter,
    data.title || '一次温暖的旅行',
    CONTENT_W,
    F.title,
    true,
  ).slice(0, 2);
  for (const ln of titleLines) {
    painter.text(ln, PAD, y + F.title, { size: F.title, color: C.title, bold: true });
    y += F.title * 1.24;
  }
  y += 8;

  // ── 日期与目的地摘要 ──
  painter.text(data.dateText || '美好时光', PAD, y + F.sub, { size: F.sub, color: C.sub });
  y += F.sub * 1.45;

  if (data.destText && data.destText.trim() !== '') {
    const destLines = wrapMemoryText(painter, data.destText, CONTENT_W, F.sub).slice(0, 1);
    painter.text(destLines[0]!, PAD, y + F.sub, { size: F.sub, color: C.accent, bold: true });
    y += F.sub * 1.45;
  }

  // ── 自定义寄语卡（有才画）──
  if (data.quote && data.quote.trim() !== '') {
    y += 6;
    const quoteLines = wrapMemoryText(painter, data.quote, CONTENT_W - 44, F.quote).slice(0, 2);
    const boxH = 26 + quoteLines.length * (F.quote * 1.38);
    painter.roundRect(PAD, y, CONTENT_W, boxH, 12, C.card, C.cardBorder, 1);
    painter.rect(PAD + 14, y + 14, 4, boxH - 28, C.accent);
    let qy = y + 16;
    for (const qln of quoteLines) {
      painter.text(qln, PAD + 28, qy + F.quote, { size: F.quote, color: C.text });
      qy += F.quote * 1.38;
    }
    y += boxH + 10;
  }

  y += 10;
  painter.line(PAD, y, MEMORY_POSTER_WIDTH - PAD, y, C.line, 1.5);
  y += 22;

  if (data.mode === 'route') {
    y = drawRouteMemoryBody(painter, data, loadedImages, y);
  } else {
    y = drawPhotoMemoryBody(painter, data, loadedImages, y);
  }

  // ── 底部品牌与生成日期印记 ──
  const footY = Math.max(y + 18, H - 72);
  painter.line(PAD, footY, MEMORY_POSTER_WIDTH - PAD, footY, C.line, 1);
  painter.text(data.brand ?? '旅行管家AllInOne', PAD, footY + 34, {
    size: F.brand,
    color: C.sub,
  });
  const stampW = painter.measure(data.generatedAt, F.brand);
  painter.text(data.generatedAt, MEMORY_POSTER_WIDTH - PAD - stampW, footY + 34, {
    size: F.brand,
    color: C.sub,
  });

  return Math.max(y + 84, footY + 58);
}

/** 绘制「行程回忆」主体：路线地图卡片 + 「路线与瞬间」时间线 */
function drawRouteMemoryBody(
  painter: MemoryPosterPainter,
  data: MemoryPosterData,
  loadedImages: Record<string, unknown>,
  startY: number,
): number {
  let y = startY;
  const allStops = data.stops ?? [];
  const stops = allStops.slice(0, MAX_MEMORY_STOPS);

  // ── 1. 路线地图卡片 ──
  const cardPad = 18;
  const mapW = CONTENT_W - cardPad * 2;
  const mapH = 354;
  const cardH = mapH + 74;

  painter.roundRect(PAD, y, CONTENT_W, cardH, 16, C.card, C.cardBorder, 1.5);

  const hasGeo = stops.some((s) => hasValidCoords(s));
  const mapTitle = hasGeo ? '行程路线图 · 按足迹坐标绘制' : '行程路线图 · 旅途足迹串联';
  painter.text(mapTitle, PAD + cardPad, y + 36, {
    size: 21,
    color: C.title,
    bold: true,
  });

  const statLabel = `${stops.length} 站`;
  const statW = painter.measure(statLabel, 18, true) + 20;
  painter.roundRect(PAD + CONTENT_W - cardPad - statW, y + 14, statW, 28, 14, C.accentSoft);
  painter.text(statLabel, PAD + CONTENT_W - cardPad - statW / 2, y + 33, {
    size: 18,
    color: C.accent,
    bold: true,
    align: 'center',
  });

  const mapX = PAD + cardPad;
  const mapY = y + 54;
  painter.roundRect(mapX, mapY, mapW, mapH, 12, C.mapBg, C.line, 1);

  // 柔和地图网格底纹
  for (let gx = mapX + 56; gx < mapX + mapW - 10; gx += 62) {
    painter.line(gx, mapY + 8, gx, mapY + mapH - 8, C.mapGrid, 1);
  }
  for (let gy = mapY + 52; gy < mapY + mapH - 10; gy += 58) {
    painter.line(mapX + 8, gy, mapX + mapW - 8, gy, C.mapGrid, 1);
  }

  // 右上角轻量指北针圆环装饰
  const compassX = mapX + mapW - 30;
  const compassY = mapY + 28;
  painter.circle(compassX, compassY, 15, C.card, C.line, 1);
  painter.text('北', compassX, compassY + 5, {
    size: 13,
    color: C.sub,
    align: 'center',
    bold: true,
  });

  const points = projectRoutePoints(stops, {
    x: mapX,
    y: mapY,
    width: mapW,
    height: mapH,
    padX: 66,
    padY: 58,
  });

  if (points.length === 0) {
    painter.text(
      '这趟行程还没有添加具体景点，生成后留作出行纪念',
      mapX + mapW / 2,
      mapY + mapH / 2 + 6,
      {
        size: 20,
        color: C.sub,
        align: 'center',
      },
    );
  } else {
    // 路线平滑弧线（底晕 + 主线）
    for (let i = 0; i < points.length - 1; i += 1) {
      const a = points[i]!;
      const b = points[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      // 微小法向弯曲，形成优雅路线弧线
      const bend = (i % 2 === 0 ? 1 : -1) * Math.min(28, Math.hypot(dx, dy) * 0.14);
      const len = Math.max(1, Math.hypot(dx, dy));
      const nx = -dy / len;
      const ny = dx / len;
      const cx1 = a.x + dx * 0.35 + nx * bend;
      const cy1 = a.y + dy * 0.35 + ny * bend;
      const cx2 = a.x + dx * 0.65 + nx * bend;
      const cy2 = a.y + dy * 0.65 + ny * bend;
      painter.curve(a.x, a.y, cx1, cy1, cx2, cy2, b.x, b.y, C.mapRouteHalo, 8);
      painter.curve(a.x, a.y, cx1, cy1, cx2, cy2, b.x, b.y, C.accent, 3.5);
    }

    // 在部分站点旁绘制精致拍立得小贴片（当站点数 <= 10 且图片加载成功时）
    if (points.length <= 10) {
      for (let i = 0; i < points.length; i += 1) {
        const pt = points[i]!;
        const img = pt.photoUrl ? loadedImages[pt.photoUrl] : undefined;
        if (img === undefined || img === null) continue;
        const thumbSize = points.length <= 6 ? 48 : 38;
        const placeAbove = pt.y > mapY + mapH * 0.55;
        const rawTx = pt.x + (i % 2 === 0 ? 14 : -thumbSize - 14);
        const tx = Math.max(mapX + 10, Math.min(mapX + mapW - thumbSize - 10, rawTx));
        const rawTy = placeAbove ? pt.y - thumbSize - 16 : pt.y + 14;
        const ty = Math.max(mapY + 10, Math.min(mapY + mapH - thumbSize - 10, rawTy));
        painter.roundRect(tx - 3, ty - 3, thumbSize + 6, thumbSize + 6, 8, C.photoFrame, C.line, 1);
        painter.image(img, tx, ty, thumbSize, thumbSize, 6);
      }
    }

    // 画序号圆点、起终点光环、站点标签
    for (let i = 0; i < points.length; i += 1) {
      const pt = points[i]!;
      const isStart = i === 0;
      const isEnd = i === points.length - 1 && points.length > 1;
      const fillColor = isStart || isEnd ? C.warmGold : C.accent;
      if (isStart || isEnd) {
        painter.circle(pt.x, pt.y, 19, C.photoFrame, fillColor, 2.5);
      }
      painter.circle(pt.x, pt.y, 14, fillColor, C.photoFrame, 2);
      painter.text(String(pt.index), pt.x, pt.y + 6, {
        size: 16,
        color: '#ffffff',
        bold: true,
        align: 'center',
      });

      // 标签优先取地点，没有则取标题；避开贴片方向放胶囊
      const rawLabel = pt.location && pt.location.trim() !== '' ? pt.location : pt.title;
      const label = ellipsize(painter, rawLabel, 118, F.mapLabel);
      const pillW = Math.min(132, painter.measure(label, F.mapLabel) + 16);
      const placeAbove = pt.y > mapY + mapH * 0.78;
      const pillX = Math.max(mapX + 8, Math.min(mapX + mapW - pillW - 8, pt.x - pillW / 2));
      const pillY = placeAbove ? pt.y - 42 : pt.y + 20;
      painter.roundRect(pillX, pillY, pillW, 24, 12, C.photoFrame, C.line, 1);
      painter.text(label, pillX + pillW / 2, pillY + 17, {
        size: F.mapLabel,
        color: C.title,
        align: 'center',
      });
    }
  }

  y += cardH + 22;

  // ── 2. 「路线与瞬间」时间线卡片 ──
  painter.text('路线与瞬间', PAD, y + F.secTitle, {
    size: F.secTitle,
    color: C.title,
    bold: true,
  });
  const photoCount = stops.filter((s) => Boolean(s.photoUrl && s.photoUrl.trim() !== '')).length;
  const subSummary =
    photoCount > 0 ? `共 ${stops.length} 站 · ${photoCount} 张瞬间` : `共 ${stops.length} 站`;
  const sumW = painter.measure(subSummary, 19);
  painter.text(subSummary, MEMORY_POSTER_WIDTH - PAD - sumW, y + F.secTitle, {
    size: 19,
    color: C.sub,
  });
  y += 44;

  if (stops.length === 0) {
    painter.roundRect(PAD, y, CONTENT_W, 108, 14, C.card, C.cardBorder, 1);
    painter.text(
      '还没有写下行程节点，在「行程」页添加后这里会自动连成路线',
      PAD + CONTENT_W / 2,
      y + 60,
      {
        size: 20,
        color: C.sub,
        align: 'center',
      },
    );
    y += 120;
    return y;
  }

  for (let i = 0; i < stops.length; i += 1) {
    const s = stops[i]!;
    const hasPhoto = Boolean(s.photoUrl && s.photoUrl.trim() !== '');
    const rowH = hasPhoto ? 132 : 84;

    painter.roundRect(PAD, y, CONTENT_W, rowH, 14, C.card, C.cardBorder, 1);

    // 左侧序号徽章 + 竖向连接线
    const badgeCx = PAD + 30;
    const badgeCy = y + 32;
    painter.circle(badgeCx, badgeCy, 14, i === 0 || i === stops.length - 1 ? C.warmGold : C.accent);
    painter.text(String(i + 1), badgeCx, badgeCy + 5, {
      size: 16,
      color: '#ffffff',
      bold: true,
      align: 'center',
    });
    if (i < stops.length - 1) {
      painter.line(badgeCx, badgeCy + 16, badgeCx, y + rowH + 14, C.line, 2, [4, 4]);
    }

    // 中间文案
    const textX = PAD + 58;
    const textMaxW = hasPhoto ? CONTENT_W - 196 : CONTENT_W - 80;
    const timeStr = formatStopTime(s);
    const metaTop = timeStr ? `${s.date.slice(5)} · ${timeStr}` : s.date.slice(5);
    painter.text(metaTop, textX, y + 29, { size: F.stopMeta, color: C.accent });

    const titleLine = ellipsize(painter, s.title, textMaxW, F.stopTitle);
    painter.text(titleLine, textX, y + 61, {
      size: F.stopTitle,
      color: C.title,
      bold: true,
    });

    if (s.location && s.location.trim() !== '') {
      const locLine = ellipsize(painter, s.location, textMaxW, F.stopMeta);
      painter.text(locLine, textX, y + 90, { size: F.stopMeta, color: C.sub });
    }

    // 右侧摘选照片相纸框
    if (hasPhoto) {
      const thumbW = 104;
      const thumbH = 104;
      const thumbX = PAD + CONTENT_W - thumbW - 14;
      const thumbY = y + 14;
      painter.roundRect(
        thumbX - 3,
        thumbY - 3,
        thumbW + 6,
        thumbH + 6,
        10,
        C.photoFrame,
        C.line,
        1,
      );
      drawImageOrPlaceholder(
        painter,
        loadedImages,
        s.photoUrl,
        thumbX,
        thumbY,
        thumbW,
        thumbH,
        8,
        '照片',
      );
    }

    y += rowH + 14;
  }

  if (allStops.length > MAX_MEMORY_STOPS) {
    const restCount = allStops.length - MAX_MEMORY_STOPS;
    painter.text(`其余 ${restCount} 个行程节点未在长图展开`, PAD + CONTENT_W / 2, y + 20, {
      size: 19,
      color: C.sub,
      align: 'center',
    });
    y += 34;
  }

  return y;
}

/** 绘制「照片回忆」主体：杂志风首图封面 + 双列相纸网格 */
function drawPhotoMemoryBody(
  painter: MemoryPosterPainter,
  data: MemoryPosterData,
  loadedImages: Record<string, unknown>,
  startY: number,
): number {
  let y = startY;
  const photos = (data.photos ?? []).slice(0, MAX_MEMORY_PHOTOS);

  if (photos.length === 0) {
    painter.roundRect(PAD, y, CONTENT_W, 220, 16, C.card, C.cardBorder, 1);
    painter.text('还没有挑选照片', PAD + CONTENT_W / 2, y + 100, {
      size: 24,
      color: C.title,
      bold: true,
      align: 'center',
    });
    painter.text('在上方勾选照片后，就能生成专属家庭画册长图', PAD + CONTENT_W / 2, y + 138, {
      size: 20,
      color: C.sub,
      align: 'center',
    });
    return y + 240;
  }

  // 第 1 张：大幅封面相纸卡
  const cover = photos[0]!;
  const coverPad = 14;
  const coverImgW = CONTENT_W - coverPad * 2;
  const coverImgH = 380;
  const coverFrameH = coverImgH + coverPad + 48;

  painter.roundRect(PAD, y, CONTENT_W, coverFrameH, 16, C.photoFrame, C.cardBorder, 1.5);
  drawImageOrPlaceholder(
    painter,
    loadedImages,
    cover.url,
    PAD + coverPad,
    y + coverPad,
    coverImgW,
    coverImgH,
    10,
    '封面瞬间',
  );
  painter.text('01 · 封面记忆', PAD + coverPad, y + coverPad + coverImgH + 32, {
    size: F.caption,
    color: C.accent,
    bold: true,
  });
  const coverDate = cover.createdAt ? cover.createdAt.slice(0, 10) : `精选共 ${photos.length} 张`;
  const cdW = painter.measure(coverDate, F.caption);
  painter.text(coverDate, PAD + CONTENT_W - coverPad - cdW, y + coverPad + coverImgH + 32, {
    size: F.caption,
    color: C.sub,
  });

  y += coverFrameH + 20;

  // 第 2..9 张：双列整齐网格（若最后一张落单，做成宽幅横卡收尾）
  const rest = photos.slice(1);
  const gap = 16;
  const colW = Math.floor((CONTENT_W - gap) / 2);
  const cellPad = 10;
  const cellImgH = 224;
  const cellFrameH = cellImgH + cellPad + 42;

  for (let i = 0; i < rest.length; i += 2) {
    const left = rest[i]!;
    const right = rest[i + 1];

    if (right === undefined) {
      // 落单最后一张：横跨整行收尾，构图平衡不留白角
      painter.roundRect(PAD, y, CONTENT_W, cellFrameH, 14, C.photoFrame, C.cardBorder, 1.2);
      drawImageOrPlaceholder(
        painter,
        loadedImages,
        left.url,
        PAD + cellPad,
        y + cellPad,
        CONTENT_W - cellPad * 2,
        cellImgH,
        8,
        `瞬间 ${String(i + 2).padStart(2, '0')}`,
      );
      const numLabel = `${String(i + 2).padStart(2, '0')} · 旅途瞬间`;
      painter.text(numLabel, PAD + cellPad, y + cellPad + cellImgH + 28, {
        size: F.caption,
        color: C.sub,
      });
      if (left.createdAt) {
        const dStr = left.createdAt.slice(0, 10);
        const dw = painter.measure(dStr, F.caption);
        painter.text(dStr, PAD + CONTENT_W - cellPad - dw, y + cellPad + cellImgH + 28, {
          size: F.caption,
          color: C.sub,
        });
      }
      y += cellFrameH + 18;
      continue;
    }

    const pair: Array<{ photo: MemoryPhotoItem; x: number; num: number }> = [
      { photo: left, x: PAD, num: i + 2 },
      { photo: right, x: PAD + colW + gap, num: i + 3 },
    ];
    for (const item of pair) {
      painter.roundRect(item.x, y, colW, cellFrameH, 14, C.photoFrame, C.cardBorder, 1.2);
      drawImageOrPlaceholder(
        painter,
        loadedImages,
        item.photo.url,
        item.x + cellPad,
        y + cellPad,
        colW - cellPad * 2,
        cellImgH,
        8,
        `瞬间 ${String(item.num).padStart(2, '0')}`,
      );
      const numStr = String(item.num).padStart(2, '0');
      painter.text(numStr, item.x + cellPad, y + cellPad + cellImgH + 28, {
        size: F.caption,
        color: C.accent,
        bold: true,
      });
      if (item.photo.createdAt) {
        const dStr = item.photo.createdAt.slice(5, 10);
        const dw = painter.measure(dStr, F.caption);
        painter.text(dStr, item.x + colW - cellPad - dw, y + cellPad + cellImgH + 28, {
          size: F.caption,
          color: C.sub,
        });
      }
    }
    y += cellFrameH + 18;
  }

  return y;
}
