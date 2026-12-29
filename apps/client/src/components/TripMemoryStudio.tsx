/**
 * 旅行回忆制作台（多端同构：小程序 + H5）
 * ============================================================================
 * 挂载在行程详情页「回忆」标签页顶部，支持两种回忆形式：
 *   1. 行程回忆：把行程安排连成旅行路线图（有经纬度按真实方位，无经纬度自动S形手绘），
 *      每个行程点可从本行程照片库挑选/更换/清除照片，生成「路线与瞬间」长图；
 *   2. 照片回忆：从本行程照片库精选最多 9 张照片，写上一句寄语，生成杂志风画册长图。
 *
 * 双端 Canvas 2D 说明：
 *   · 严禁使用老版 createCanvasContext，统一使用 `<Canvas type="2d">` 同层渲染；
 *   · H5 使用 `new window.Image()`（crossOrigin='anonymous'）避免画布污染，
 *     小程序先 downloadFile / getImageInfo 取本地路径再交给 `node.createImage()`；
 *   · 单张图片加载超时（6s）或失败时静默跳过，由纯逻辑层降级占位，绝不卡死生成流程；
 *   · 保存相册与权限引导完整复用 `utils/posterShare.ts`。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Canvas, Image, Input, ScrollView, Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';

import { api } from '../api/index';
import type { ItineraryItem, MediaAsset } from '../api/types';
import { useAsync } from '../hooks/useAsync';
import {
  MAX_MEMORY_PHOTOS,
  MAX_MEMORY_STOPS,
  MEMORY_POSTER_WIDTH,
  autoAssignStopPhotos,
  drawMemoryPoster,
  estimateMemoryPosterHeight,
  projectRoutePoints,
  type MemoryMode,
  type MemoryPhotoItem,
  type MemoryPosterData,
  type MemoryPosterPainter,
  type MemoryStopInput,
} from '../utils/memoryPoster';
import {
  albumSaveFailureText,
  exportFailureText,
  isAlbumAuthDenied,
  isPrivacyScopeMissing,
  isUserCancel,
  shareFailureText,
} from '../utils/posterShare';
import { todayYmd } from '../utils/constants';
import { Icon } from './Icon';
import { ErrorBox, Loading } from './Loading';
import { shortDate } from './shared';

const IS_WEAPP = process.env.TARO_ENV === 'weapp';
const CANVAS_ID = 'trip-memory-studio-canvas';
const FONT_STACK = '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
const WEAPP_FONT_STACK = 'sans-serif';

interface WeappCanvasImage {
  src: string;
  width: number;
  height: number;
  onload: (() => void) | null;
  onerror: ((err?: unknown) => void) | null;
}

interface WeappCanvasNode {
  width: number;
  height: number;
  getContext(type: '2d'): unknown;
  createImage?(): WeappCanvasImage;
  requestAnimationFrame?(cb: () => void): number;
}

function toast(title: string, icon: 'none' | 'success' = 'none'): void {
  void Taro.showToast({ title, icon });
}

function withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

async function waitForWeappCanvas(timeoutMs = 2500): Promise<WeappCanvasNode> {
  const started = Date.now();
  for (;;) {
    const node = await new Promise<WeappCanvasNode | null>((resolve) => {
      Taro.createSelectorQuery()
        .select(`#${CANVAS_ID}`)
        .fields({ node: true, size: true }, (res) => {
          const found = (res as { node?: WeappCanvasNode } | null | undefined)?.node;
          resolve(found ?? null);
        })
        .exec();
    });
    if (node !== null && node !== undefined) return node;
    if (Date.now() - started > timeoutMs) throw new Error('画布未就绪，请重试');
    await new Promise<void>((r) => {
      setTimeout(r, 60);
    });
  }
}

async function waitForWebCanvas(timeoutMs = 2500): Promise<HTMLCanvasElement> {
  const started = Date.now();
  for (;;) {
    const host = document.getElementById(CANVAS_ID);
    const found = host instanceof HTMLCanvasElement ? host : host?.querySelector('canvas');
    if (found !== null && found !== undefined) return found;
    if (Date.now() - started > timeoutMs) throw new Error('画布未就绪，请重试');
    await new Promise<void>((r) => {
      setTimeout(r, 60);
    });
  }
}

/**
 * H5 加载单张图片到 HTMLImageElement。
 * 🔴 必须设 crossOrigin = 'anonymous'（非 data/blob 时）：如果把未带跨域头的图画进 canvas，
 *    后续 toDataURL 会直接报安全错误导致整张长图导出失败；宁可跳过单张图也不拖垮整张长图。
 */
function loadWebImage(url: string, timeoutMs = 6000): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!url || typeof window === 'undefined') {
      resolve(null);
      return;
    }
    const img = new window.Image();
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok ? img : null);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    if (!url.startsWith('data:') && !url.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = url;
  });
}

/**
 * 小程序加载单张图片到 `canvasNode.createImage()`。
 * 先把网络图片通过 downloadFile / getImageInfo 落到本地临时路径，避免真机直连慢或偶发失败；
 * 任何一步超时/出错均静默返回 null。
 */
async function loadWeappImage(
  node: WeappCanvasNode,
  url: string,
  timeoutMs = 6000,
): Promise<WeappCanvasImage | null> {
  if (!url || typeof node.createImage !== 'function') return null;
  let localSrc = url;
  // 排除微信开发者工具 / 真机的本地临时路径协议 http://tmp/ 与 http://usr/
  const isRemoteHttp = /^https?:\/\//i.test(url) && !/^http:\/\/(tmp|usr)\//i.test(url);
  if (isRemoteHttp) {
    try {
      const dl = await withTimeout(Taro.downloadFile({ url }), timeoutMs);
      if (dl.statusCode === 200 && dl.tempFilePath) {
        localSrc = dl.tempFilePath;
      } else {
        const info = await withTimeout(Taro.getImageInfo({ src: url }), timeoutMs);
        if (info.path) localSrc = info.path;
      }
    } catch {
      try {
        const info = await withTimeout(Taro.getImageInfo({ src: url }), timeoutMs);
        if (!info.path) return null;
        localSrc = info.path;
      } catch {
        return null;
      }
    }
  }

  return new Promise((resolve) => {
    const img = node.createImage!();
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok ? img : null);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = localSrc;
  });
}

/** 批量去重加载所需图片，单张失败不影响其余图片与生成流程 */
async function loadImagesForCanvas(
  urls: string[],
  weappNode: WeappCanvasNode | null,
): Promise<Record<string, unknown>> {
  const uniqueUrls = [...new Set(urls.filter((u) => u.trim() !== ''))];
  if (uniqueUrls.length === 0) return {};
  const entries = await Promise.all(
    uniqueUrls.map(async (url) => {
      try {
        const loaded = weappNode ? await loadWeappImage(weappNode, url) : await loadWebImage(url);
        return [url, loaded] as const;
      } catch {
        return [url, null] as const;
      }
    }),
  );
  const dict: Record<string, unknown> = {};
  for (const [url, img] of entries) {
    if (img !== null) dict[url] = img;
  }
  return dict;
}

/** 在 Canvas 2D 中按圆角路径裁剪 */
function traceRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

/** 创建 2D Canvas 统一绘制适配器（H5 与小程序共用） */
function createMemoryPainter(
  ctx: CanvasRenderingContext2D,
  fontStack: string,
): MemoryPosterPainter {
  return {
    rect: (x, y, w, h, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    },
    roundRect: (x, y, w, h, r, fillColor, strokeColor, strokeWidth) => {
      traceRoundRect(ctx, x, y, w, h, r);
      ctx.fillStyle = fillColor;
      ctx.fill();
      if (strokeColor) {
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth ?? 1;
        ctx.stroke();
      }
    },
    circle: (cx, cy, r, fillColor, strokeColor, strokeWidth) => {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = fillColor;
      ctx.fill();
      if (strokeColor) {
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth ?? 1;
        ctx.stroke();
      }
    },
    line: (x1, y1, x2, y2, color, width, dash) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      if (dash && typeof ctx.setLineDash === 'function') {
        ctx.setLineDash(dash);
      }
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();
    },
    curve: (x1, y1, cx1, cy1, cx2, cy2, x2, y2, color, width, dash) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      if (dash && typeof ctx.setLineDash === 'function') {
        ctx.setLineDash(dash);
      }
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.bezierCurveTo(cx1, cy1, cx2, cy2, x2, y2);
      ctx.stroke();
      ctx.restore();
    },
    text: (content, x, y, opts) => {
      ctx.save();
      ctx.fillStyle = opts.color;
      ctx.font = `${opts.bold === true ? 'bold ' : ''}${opts.size}px ${fontStack}`;
      ctx.textAlign = opts.align ?? 'left';
      ctx.fillText(content, x, y);
      ctx.restore();
    },
    measure: (content, size, bold) => {
      ctx.font = `${bold === true ? 'bold ' : ''}${size}px ${fontStack}`;
      return ctx.measureText(content).width;
    },
    image: (rawImg, x, y, w, h, radius = 0) => {
      const img = rawImg as CanvasImageSource & { width?: number; height?: number };
      const iw = Number(img.width ?? 0);
      const ih = Number(img.height ?? 0);
      ctx.save();
      if (radius > 0) {
        traceRoundRect(ctx, x, y, w, h, radius);
        ctx.clip();
      }
      if (iw > 0 && ih > 0) {
        // 居中裁剪（aspectFill），保证任意比例照片都不拉伸变形
        const targetRatio = w / h;
        const imgRatio = iw / ih;
        let sx = 0;
        let sy = 0;
        let sw = iw;
        let sh = ih;
        if (imgRatio > targetRatio) {
          sw = ih * targetRatio;
          sx = (iw - sw) / 2;
        } else if (imgRatio < targetRatio) {
          sh = iw / targetRatio;
          sy = (ih - sh) / 2;
        }
        ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
      } else {
        ctx.drawImage(img, x, y, w, h);
      }
      ctx.restore();
    },
  };
}

function sortItineraries(items: ItineraryItem[]): ItineraryItem[] {
  return [...items].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    const ta = a.startTime ?? '';
    const tb = b.startTime ?? '';
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.sortOrder - b.sortOrder;
  });
}

export interface TripMemoryStudioProps {
  tripId: string;
  tripTitle: string;
  /** 是否只读模式（仅用于调整 0 行程点时的空态引导文案，不关闭本地制作长图能力） */
  readonly?: boolean;
  /** 同会话内刚上传但尚未拿到持久 URL 的本地路径缓存 */
  localImages?: Record<string, string>;
}

export function TripMemoryStudio({
  tripId,
  tripTitle,
  readonly = false,
  localImages,
}: TripMemoryStudioProps): ReactElement {
  const tripQ = useAsync(
    useCallback(() => api.getTrip(tripId), [tripId]),
    [tripId],
  );
  const itinQ = useAsync(
    useCallback(() => api.listItineraries(tripId), [tripId]),
    [tripId],
  );
  const mediaQ = useAsync(
    useCallback(() => api.listMedia({ tripId }), [tripId]),
    [tripId],
  );

  const [mode, setMode] = useState<MemoryMode>('route');
  const [customTitle, setCustomTitle] = useState(tripTitle);
  const titleTouchedRef = useRef(false);
  const [quote, setQuote] = useState('');

  // 行程回忆：站点 ID -> 照片 ID
  const [stopPhotoMap, setStopPhotoMap] = useState<Record<string, string>>({});
  const stopPhotoTouchedRef = useRef(false);
  const [editingStopId, setEditingStopId] = useState<string | null>(null);

  // 照片回忆：已选照片 ID 列表（保留勾选顺序，最多 9 张）
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<string[]>([]);
  const selectedPhotosTouchedRef = useRef(false);

  // 长图预览弹层状态
  const [sheetOpen, setSheetOpen] = useState(false);
  const [canvasHeight, setCanvasHeight] = useState(1100);
  const [previewScale, setPreviewScale] = useState(0.45);
  const [imagePath, setImagePath] = useState('');
  const [busy, setBusy] = useState(false);
  const [renderErr, setRenderErr] = useState('');
  const drewRef = useRef(false);
  const renderSeqRef = useRef(0);

  // 实时地图预览尺寸（按视口宽度一次计算，双端一致）
  const previewBox = useMemo(() => {
    try {
      const w = Taro.getSystemInfoSync().windowWidth || 375;
      const boxW = Math.max(260, Math.min(w - 56, 480));
      const boxH = Math.round(boxW * 0.62);
      return { width: boxW, height: boxH };
    } catch {
      return { width: 318, height: 198 };
    }
  }, []);

  useEffect(() => {
    try {
      const w = Taro.getSystemInfoSync().windowWidth || 375;
      const box = Math.min(w - 56, 520);
      setPreviewScale(Math.max(0.3, Math.min(1, box / MEMORY_POSTER_WIDTH)));
    } catch {
      setPreviewScale(0.45);
    }
  }, []);

  const trip = tripQ.data;
  const resolvedTripTitle = trip?.title ?? tripTitle;

  useEffect(() => {
    if (!titleTouchedRef.current && resolvedTripTitle !== '' && resolvedTripTitle !== customTitle) {
      setCustomTitle(resolvedTripTitle);
    }
  }, [resolvedTripTitle, customTitle]);

  const sortedStops = useMemo<MemoryStopInput[]>(() => {
    const raw = sortItineraries(itinQ.data ?? []);
    return raw.map((it) => ({
      id: it.id,
      date: it.date,
      ...(it.startTime ? { startTime: it.startTime } : {}),
      ...(it.endTime ? { endTime: it.endTime } : {}),
      title: it.title,
      ...(it.location ? { location: it.location } : {}),
      ...(typeof it.lat === 'number' ? { lat: it.lat } : {}),
      ...(typeof it.lng === 'number' ? { lng: it.lng } : {}),
    }));
  }, [itinQ.data]);

  const tripPhotos = useMemo<MemoryPhotoItem[]>(() => {
    const raw: MediaAsset[] = mediaQ.data ?? [];
    return raw
      .filter((m) => m.mimeType.startsWith('image/') || m.mimeType === '')
      .map((m) => ({
        id: m.id,
        url: localImages?.[m.id] ?? m.url ?? '',
        createdAt: m.createdAt,
      }));
  }, [mediaQ.data, localImages]);

  const photoById = useMemo(() => new Map(tripPhotos.map((p) => [p.id, p])), [tripPhotos]);

  // 数据到位后初始化智能配图与默认精选照片
  useEffect(() => {
    if (stopPhotoTouchedRef.current) return;
    if (sortedStops.length === 0 || tripPhotos.length === 0) return;
    setStopPhotoMap(autoAssignStopPhotos(sortedStops, tripPhotos));
  }, [sortedStops, tripPhotos]);

  useEffect(() => {
    if (selectedPhotosTouchedRef.current) return;
    if (tripPhotos.length === 0) return;
    setSelectedPhotoIds(tripPhotos.slice(0, MAX_MEMORY_PHOTOS).map((p) => p.id));
  }, [tripPhotos]);

  // 合并了已选照片地址的站点数组
  const stopsWithPhotos = useMemo<MemoryStopInput[]>(
    () =>
      sortedStops.map((s) => {
        const pid = stopPhotoMap[s.id];
        const photo = pid ? photoById.get(pid) : undefined;
        return {
          ...s,
          ...(photo ? { photoId: photo.id, photoUrl: photo.url } : {}),
        };
      }),
    [sortedStops, stopPhotoMap, photoById],
  );

  // 实时地图路线投影点（最多展示前 MAX_MEMORY_STOPS 站，与长图一致）
  const previewPoints = useMemo(
    () =>
      projectRoutePoints(stopsWithPhotos.slice(0, MAX_MEMORY_STOPS), {
        x: 0,
        y: 0,
        width: previewBox.width,
        height: previewBox.height,
        padX: 34,
        padY: 32,
      }),
    [stopsWithPhotos, previewBox],
  );

  const previewSegments = useMemo(() => {
    const segs: Array<{ x: number; y: number; len: number; deg: number }> = [];
    for (let i = 0; i < previewPoints.length - 1; i += 1) {
      const a = previewPoints[i]!;
      const b = previewPoints[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
      segs.push({ x: a.x, y: a.y, len, deg });
    }
    return segs;
  }, [previewPoints]);

  const hasGeoCoords = useMemo(() => previewPoints.some((p) => p.hasCoords), [previewPoints]);

  const selectedPhotos = useMemo<MemoryPhotoItem[]>(() => {
    const list: MemoryPhotoItem[] = [];
    for (const id of selectedPhotoIds) {
      const p = photoById.get(id);
      if (p) list.push(p);
    }
    return list.slice(0, MAX_MEMORY_PHOTOS);
  }, [selectedPhotoIds, photoById]);

  /** 组装当前模式的绘制数据 */
  const posterData = useMemo<MemoryPosterData>(() => {
    const dateParts = [trip?.startDate, trip?.endDate].filter(Boolean);
    const dateText = dateParts.length > 0 ? dateParts.join(' ~ ') : '美好旅程';
    const destText = (trip?.destinations ?? []).map((d) => d.name).join(' · ');
    const title = customTitle.trim() || resolvedTripTitle || '旅行回忆';
    const todayStr = shortDate(todayYmd());

    return {
      mode,
      title,
      dateText,
      ...(destText !== '' ? { destText } : {}),
      ...(mode === 'photo' && quote.trim() !== '' ? { quote: quote.trim() } : {}),
      ...(mode === 'route' ? { stops: stopsWithPhotos } : { photos: selectedPhotos }),
      generatedAt: `生成于 ${todayStr}`,
    };
  }, [mode, trip, customTitle, resolvedTripTitle, quote, stopsWithPhotos, selectedPhotos]);

  const neededHeight = useMemo(() => estimateMemoryPosterHeight(posterData), [posterData]);

  useEffect(() => {
    if (!sheetOpen) return;
    setCanvasHeight(neededHeight);
    drewRef.current = false;
    setImagePath('');
  }, [neededHeight, sheetOpen]);

  /** 执行 Canvas 2D 绘制并导出图片（带递增序号防止并发竞态覆盖） */
  const renderPoster = useCallback(async () => {
    const seq = ++renderSeqRef.current;
    setRenderErr('');
    setBusy(true);
    try {
      const targetHeight = estimateMemoryPosterHeight(posterData);
      const imageUrls =
        posterData.mode === 'route'
          ? (posterData.stops ?? []).slice(0, MAX_MEMORY_STOPS).map((s) => s.photoUrl ?? '')
          : (posterData.photos ?? []).slice(0, MAX_MEMORY_PHOTOS).map((p) => p.url);

      if (IS_WEAPP) {
        const node = await waitForWeappCanvas();
        if (seq !== renderSeqRef.current) return;
        node.width = MEMORY_POSTER_WIDTH;
        node.height = targetHeight;
        const ctx = node.getContext('2d') as CanvasRenderingContext2D | null;
        if (ctx === null) throw new Error('当前环境不支持生成图片');
        const loaded = await loadImagesForCanvas(imageUrls, node);
        if (seq !== renderSeqRef.current) return;
        drawMemoryPoster(createMemoryPainter(ctx, WEAPP_FONT_STACK), posterData, loaded);

        await new Promise<void>((resolve) => {
          if (typeof node.requestAnimationFrame === 'function') {
            node.requestAnimationFrame(() => resolve());
          } else {
            setTimeout(resolve, 40);
          }
        });
        if (seq !== renderSeqRef.current) return;

        const res = await withTimeout(
          Taro.canvasToTempFilePath({
            canvas: node as unknown as NonNullable<
              Parameters<typeof Taro.canvasToTempFilePath>[0]['canvas']
            >,
            x: 0,
            y: 0,
            width: MEMORY_POSTER_WIDTH,
            height: targetHeight,
            destWidth: MEMORY_POSTER_WIDTH,
            destHeight: targetHeight,
          }),
          10000,
        );
        if (seq !== renderSeqRef.current) return;
        setImagePath(res.tempFilePath);
      } else {
        const el = await waitForWebCanvas();
        if (seq !== renderSeqRef.current) return;
        const dpr = 2;
        el.width = MEMORY_POSTER_WIDTH * dpr;
        el.height = targetHeight * dpr;
        el.style.width = '100%';
        el.style.height = 'auto';
        el.style.display = 'block';
        const hostEl = document.getElementById(CANVAS_ID);
        if (hostEl !== null && hostEl !== el) {
          hostEl.style.width = '100%';
          hostEl.style.height = 'auto';
        }
        const ctx = el.getContext('2d');
        if (ctx === null) throw new Error('当前环境不支持生成图片');
        const loaded = await loadImagesForCanvas(imageUrls, null);
        if (seq !== renderSeqRef.current) return;
        ctx.scale(dpr, dpr);
        drawMemoryPoster(createMemoryPainter(ctx, FONT_STACK), posterData, loaded);
        if (seq !== renderSeqRef.current) return;
        setImagePath(el.toDataURL('image/png'));
      }
      drewRef.current = true;
    } catch {
      if (seq === renderSeqRef.current) {
        setRenderErr(exportFailureText());
      }
    } finally {
      if (seq === renderSeqRef.current) {
        setBusy(false);
      }
    }
  }, [posterData]);

  // 弹层打开且画布高度同步后自动绘制
  useEffect(() => {
    if (!sheetOpen) return;
    if (canvasHeight !== neededHeight) return;
    if (drewRef.current) return;
    void renderPoster();
  }, [sheetOpen, canvasHeight, neededHeight, renderPoster]);

  const openGenerateSheet = (): void => {
    renderSeqRef.current += 1;
    setCanvasHeight(neededHeight);
    setImagePath('');
    setRenderErr('');
    drewRef.current = false;
    setSheetOpen(true);
  };

  const closeGenerateSheet = (): void => {
    renderSeqRef.current += 1;
    setBusy(false);
    setSheetOpen(false);
  };

  const notice = async (title: string, content: string): Promise<void> => {
    try {
      await Taro.showModal({ title, content, showCancel: false, confirmText: '知道了' });
    } catch {
      toast(title);
    }
  };

  /** 保存到相册 / 图册 */
  const saveToAlbum = async (): Promise<void> => {
    if (busy) return;
    if (imagePath === '') {
      toast('回忆长图还在生成，请稍等片刻');
      return;
    }
    if (IS_WEAPP) {
      try {
        await Taro.saveImageToPhotosAlbum({ filePath: imagePath });
        toast('已保存到相册', 'success');
        return;
      } catch (e: unknown) {
        if (isUserCancel(e)) return;
        if (isPrivacyScopeMissing(e)) {
          await notice('暂时存不进相册', albumSaveFailureText(e));
          return;
        }
        if (isAlbumAuthDenied(e)) {
          let goSetting = false;
          try {
            const res = await Taro.showModal({
              title: '需要相册权限',
              content: albumSaveFailureText(e),
              confirmText: '去设置',
              cancelText: '暂不保存',
            });
            goSetting = res.confirm;
          } catch {
            goSetting = false;
          }
          if (!goSetting) {
            toast('已取消保存');
            return;
          }
          try {
            await Taro.openSetting();
          } catch {
            /* 继续重试保存以确认权限状态 */
          }
          try {
            await Taro.saveImageToPhotosAlbum({ filePath: imagePath });
            toast('已保存到相册', 'success');
          } catch (retryErr: unknown) {
            await notice('还是存不进相册', albumSaveFailureText(retryErr));
          }
          return;
        }
        await notice('保存没有成功', albumSaveFailureText(e));
        return;
      }
    }

    // H5 端触发下载
    try {
      const safeName = (customTitle.trim() || resolvedTripTitle || '旅行回忆').replace(
        /[\\/:*?"<>|]/g,
        '-',
      );
      const a = document.createElement('a');
      a.href = imagePath;
      a.download = `${safeName}-回忆长图.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      toast('已保存到下载', 'success');
    } catch {
      await notice('保存没有成功', '可以长按上方长图直接保存，或稍后再试。');
    }
  };

  /** 转发给好友 */
  const shareToFriend = async (): Promise<void> => {
    if (busy) return;
    if (imagePath === '') {
      toast('回忆长图还在生成，请稍等片刻');
      return;
    }
    if (IS_WEAPP) {
      const wxApi = Taro as unknown as {
        showShareImageMenu?: (opts: { path: string }) => Promise<unknown>;
      };
      if (typeof wxApi.showShareImageMenu === 'function') {
        try {
          await wxApi.showShareImageMenu({ path: imagePath });
          return;
        } catch (e: unknown) {
          if (isUserCancel(e)) return;
          const msg = shareFailureText(e);
          if (msg !== '') await notice('转发提示', msg);
          return;
        }
      }
      await notice('提示', '请先点「保存到图册」，再到微信聊天里选相册图片发给家人。');
      return;
    }

    await notice('发给家人好友', '请先点「保存到图册」，或长按长图保存后发到微信群里。');
  };

  /** 选中或切换某张照片回忆 */
  const togglePhotoSelection = (photoId: string): void => {
    selectedPhotosTouchedRef.current = true;
    setSelectedPhotoIds((prev) => {
      if (prev.includes(photoId)) {
        return prev.filter((id) => id !== photoId);
      }
      if (prev.length >= MAX_MEMORY_PHOTOS) {
        toast(`最多挑 ${MAX_MEMORY_PHOTOS} 张照片`);
        return prev;
      }
      return [...prev, photoId];
    });
  };

  /** 为行程节点设置照片 */
  const assignStopPhoto = (stopId: string, photoId: string | null): void => {
    stopPhotoTouchedRef.current = true;
    setStopPhotoMap((prev) => {
      const next = { ...prev };
      if (photoId === null) {
        delete next[stopId];
      } else {
        next[stopId] = photoId;
      }
      return next;
    });
    setEditingStopId(null);
  };

  const editingStop = useMemo(
    () => sortedStops.find((s) => s.id === editingStopId) ?? null,
    [sortedStops, editingStopId],
  );

  if (tripQ.loading || itinQ.loading || mediaQ.loading) {
    return <Loading text="正在整理路线与照片…" />;
  }
  if (tripQ.error) return <ErrorBox message={tripQ.error} onRetry={tripQ.reload} />;
  if (itinQ.error) return <ErrorBox message={itinQ.error} onRetry={itinQ.reload} />;
  if (mediaQ.error) return <ErrorBox message={mediaQ.error} onRetry={mediaQ.reload} />;

  return (
    <View className="mem-studio card">
      {/* 头部标题 + 回忆形式切换胶囊 */}
      <View className="mem-studio__head">
        <View>
          <Text className="mem-studio__title">生成旅行回忆</Text>
          <Text className="mem-studio__sub">挑一种喜欢的样子，做成高清长图存进相册</Text>
        </View>
      </View>

      <View className="mem-studio__modes">
        <View
          className={
            mode === 'route' ? 'mem-studio__mode mem-studio__mode--on' : 'mem-studio__mode'
          }
          onClick={() => setMode('route')}
        >
          <Icon name="route" size={14} />
          <View className="mem-studio__mode-text">
            <Text className="mem-studio__mode-name">行程回忆</Text>
            <Text className="mem-studio__mode-desc">地图路线 + 景点照片</Text>
          </View>
        </View>
        <View
          className={
            mode === 'photo' ? 'mem-studio__mode mem-studio__mode--on' : 'mem-studio__mode'
          }
          onClick={() => setMode('photo')}
        >
          <Icon name="camera" size={14} />
          <View className="mem-studio__mode-text">
            <Text className="mem-studio__mode-name">照片回忆</Text>
            <Text className="mem-studio__mode-desc">精选相册画册</Text>
          </View>
        </View>
      </View>

      {/* 自定义回忆标题 */}
      <View className="mem-studio__field">
        <Text className="mem-studio__label">回忆标题</Text>
        <Input
          className="input"
          value={customTitle}
          maxlength={40}
          placeholder="给这份回忆起个名字"
          onInput={(e) => {
            titleTouchedRef.current = true;
            setCustomTitle(e.detail.value);
          }}
        />
      </View>

      {mode === 'route' ? (
        <View className="mem-studio__route-pane">
          <View className="mem-studio__sec-head">
            <Text className="mem-studio__label">
              {hasGeoCoords ? '路线地图预览（按足迹坐标）' : '路线地图预览（手绘串联）'}
            </Text>
            <Text className="mem-studio__hint">
              {sortedStops.length > 0 ? '点站点可配照片' : '暂无安排'}
            </Text>
          </View>

          {/* 轻量 DOM/CSS 路线图实时预览 */}
          <View
            className="mem-studio__map"
            style={{ width: `${previewBox.width}px`, height: `${previewBox.height}px` }}
          >
            <View className="mem-studio__map-grid" />
            {previewPoints.length === 0 ? (
              <View className="mem-studio__map-empty">
                <Text className="muted">
                  {readonly
                    ? '这趟行程还没有行程安排，可直接切换到「照片回忆」制作画册'
                    : '还没有行程安排，先去「行程」页加几个景点吧'}
                </Text>
              </View>
            ) : (
              <>
                {previewSegments.map((seg, idx) => (
                  <View
                    key={`seg-${idx}`}
                    className="mem-studio__line"
                    style={{
                      left: `${seg.x}px`,
                      top: `${seg.y}px`,
                      width: `${seg.len}px`,
                      transform: `rotate(${seg.deg}deg)`,
                    }}
                  />
                ))}

                {previewPoints.map((pt, idx) => {
                  const isEdge = idx === 0 || idx === previewPoints.length - 1;
                  return (
                    <View
                      key={pt.id}
                      className="mem-studio__node"
                      style={{ left: `${pt.x}px`, top: `${pt.y}px` }}
                      onClick={() => setEditingStopId(pt.id)}
                    >
                      {pt.photoUrl ? (
                        <Image
                          className="mem-studio__node-thumb"
                          src={pt.photoUrl}
                          mode="aspectFill"
                        />
                      ) : null}
                      <View
                        className={
                          isEdge ? 'mem-studio__dot mem-studio__dot--edge' : 'mem-studio__dot'
                        }
                      >
                        <Text className="mem-studio__dot-num">{pt.index}</Text>
                      </View>
                      <Text className="mem-studio__node-name">{pt.location || pt.title}</Text>
                    </View>
                  );
                })}
              </>
            )}
          </View>

          {/* 站点列表：更方便长辈点选换照片 */}
          {stopsWithPhotos.length > 0 ? (
            <View className="mem-studio__stops">
              {stopsWithPhotos.slice(0, MAX_MEMORY_STOPS).map((stop, idx) => (
                <View
                  key={stop.id}
                  className="mem-studio__stop-row"
                  onClick={() => setEditingStopId(stop.id)}
                >
                  <View className="mem-studio__stop-badge">
                    <Text className="mem-studio__stop-num">{idx + 1}</Text>
                  </View>
                  <View className="mem-studio__stop-info">
                    <Text className="mem-studio__stop-title">{stop.title}</Text>
                    <Text className="mem-studio__stop-meta">
                      {stop.date.slice(5)}
                      {stop.location ? ` · ${stop.location}` : ''}
                    </Text>
                  </View>
                  {stop.photoUrl ? (
                    <Image className="mem-studio__stop-pic" src={stop.photoUrl} mode="aspectFill" />
                  ) : (
                    <View className="mem-studio__stop-pick">
                      <Text className="mem-studio__stop-pick-text">
                        {tripPhotos.length > 0 ? '选照片' : '无照片'}
                      </Text>
                    </View>
                  )}
                </View>
              ))}
              {stopsWithPhotos.length > MAX_MEMORY_STOPS ? (
                <Text className="mem-studio__more-hint">
                  长图将展示前 {MAX_MEMORY_STOPS} 站（共 {stopsWithPhotos.length} 站）
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : (
        <View className="mem-studio__photo-pane">
          <View className="mem-studio__field">
            <Text className="mem-studio__label">写一句话寄语（可选）</Text>
            <Input
              className="input"
              value={quote}
              maxlength={60}
              placeholder="比如：吹过海风的一周，一家人平平安安真好"
              onInput={(e) => setQuote(e.detail.value)}
            />
          </View>

          <View className="mem-studio__sec-head">
            <Text className="mem-studio__label">
              挑选照片（已选 {selectedPhotos.length} / {MAX_MEMORY_PHOTOS} 张）
            </Text>
            {tripPhotos.length > 0 ? (
              <View className="mem-studio__quick-ops">
                <Text
                  className="mem-studio__quick-btn"
                  onClick={() => {
                    selectedPhotosTouchedRef.current = true;
                    setSelectedPhotoIds(tripPhotos.slice(0, MAX_MEMORY_PHOTOS).map((p) => p.id));
                  }}
                >
                  精选前9张
                </Text>
                <Text
                  className="mem-studio__quick-btn"
                  onClick={() => {
                    selectedPhotosTouchedRef.current = true;
                    setSelectedPhotoIds([]);
                  }}
                >
                  清空
                </Text>
              </View>
            ) : null}
          </View>

          {tripPhotos.length === 0 ? (
            <View className="mem-studio__photo-empty">
              <Text className="muted">这趟行程还没上传照片，先去「照片」标签挑几张吧</Text>
            </View>
          ) : (
            <View className="mem-studio__photo-grid">
              {tripPhotos.map((p) => {
                const orderIdx = selectedPhotoIds.indexOf(p.id);
                const checked = orderIdx !== -1;
                return (
                  <View
                    key={p.id}
                    className={
                      checked
                        ? 'mem-studio__photo-cell mem-studio__photo-cell--on'
                        : 'mem-studio__photo-cell'
                    }
                    onClick={() => togglePhotoSelection(p.id)}
                  >
                    {p.url !== '' ? (
                      <Image className="mem-studio__photo-img" src={p.url} mode="aspectFill" />
                    ) : (
                      <View className="mem-studio__photo-ph">
                        <Icon name="camera" size={20} />
                      </View>
                    )}
                    <View
                      className={
                        checked ? 'mem-studio__check mem-studio__check--on' : 'mem-studio__check'
                      }
                    >
                      <Text className="mem-studio__check-txt">
                        {checked ? String(orderIdx + 1) : ''}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      )}

      {/* 主操作按钮 */}
      <View className="mem-studio__cta" onClick={openGenerateSheet}>
        <Icon name="sparkles" size={16} />
        <Text className="mem-studio__cta-text">生成并保存到图册</Text>
      </View>

      {/* 站点底部选图弹层 */}
      {editingStop !== null ? (
        <View className="sheet-root">
          <View className="sheet-mask" onClick={() => setEditingStopId(null)} />
          <View className="sheet">
            <View className="sheet__head">
              <Text className="sheet__title">为「{editingStop.title}」挑一张照片</Text>
              <View className="sheet__close" onClick={() => setEditingStopId(null)}>
                <Icon name="close" size={16} />
              </View>
            </View>

            {tripPhotos.length === 0 ? (
              <View className="mem-studio__picker-empty">
                <Text className="muted">这趟行程还没有照片，先去「照片」标签上传几张吧</Text>
              </View>
            ) : (
              <ScrollView scrollY className="mem-studio__picker-scroll">
                <View className="mem-studio__picker-grid">
                  {tripPhotos.map((p) => {
                    const currentId = stopPhotoMap[editingStop.id];
                    const active = currentId === p.id;
                    return (
                      <View
                        key={p.id}
                        className={
                          active
                            ? 'mem-studio__photo-cell mem-studio__photo-cell--on'
                            : 'mem-studio__photo-cell'
                        }
                        onClick={() => assignStopPhoto(editingStop.id, p.id)}
                      >
                        {p.url !== '' ? (
                          <Image className="mem-studio__photo-img" src={p.url} mode="aspectFill" />
                        ) : (
                          <View className="mem-studio__photo-ph">
                            <Icon name="camera" size={20} />
                          </View>
                        )}
                        {active ? (
                          <View className="mem-studio__check mem-studio__check--on">
                            <Text className="mem-studio__check-txt">✓</Text>
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </ScrollView>
            )}

            <View className="sheet__ops">
              {stopPhotoMap[editingStop.id] ? (
                <View
                  className="btn btn--ghost sheet__op"
                  onClick={() => assignStopPhoto(editingStop.id, null)}
                >
                  <Text>清除这张照片</Text>
                </View>
              ) : null}
              <View className="btn btn--ghost sheet__op" onClick={() => setEditingStopId(null)}>
                <Text>关闭</Text>
              </View>
            </View>
          </View>
        </View>
      ) : null}

      {/* 高清 Canvas 2D 长图生成预览弹层 */}
      {sheetOpen ? (
        <View className="sheet-root">
          <View className="sheet-mask" onClick={closeGenerateSheet} />
          <View className="sheet sheet--tall">
            <View className="sheet__head">
              <Text className="sheet__title">
                {mode === 'route' ? '行程回忆长图' : '照片回忆长图'}
              </Text>
              <View className="sheet__close" onClick={closeGenerateSheet}>
                <Icon name="close" size={16} />
              </View>
            </View>

            {renderErr !== '' ? (
              <View className="poster-err">
                <Text className="poster-err__text">{renderErr}</Text>
                <View
                  className={`poster-err__retry${busy ? ' poster-err__retry--busy' : ''}`}
                  onClick={busy ? undefined : () => void renderPoster()}
                >
                  重新生成
                </View>
              </View>
            ) : null}

            <ScrollView scrollY className="poster-sheet__body">
              <Text className="sheet__hint poster-hint">
                {busy
                  ? '正在把路线与照片拼成一张回忆长图，请稍等…'
                  : '长图已生成，可以直接保存到手机图册或发给家人'}
              </Text>

              <View
                className="poster-sheet__canvas-box"
                style={IS_WEAPP ? { height: canvasHeight * previewScale + 2 } : undefined}
              >
                <View
                  style={
                    IS_WEAPP
                      ? {
                          width: `${MEMORY_POSTER_WIDTH}px`,
                          height: `${canvasHeight}px`,
                          transform: `scale(${previewScale})`,
                          transformOrigin: 'top left',
                        }
                      : { width: '100%' }
                  }
                >
                  <Canvas
                    type="2d"
                    canvasId={IS_WEAPP ? undefined : CANVAS_ID}
                    id={CANVAS_ID}
                    style={
                      IS_WEAPP
                        ? { width: `${MEMORY_POSTER_WIDTH}px`, height: `${canvasHeight}px` }
                        : { width: '100%', height: 'auto', display: 'block' }
                    }
                  />
                </View>
              </View>
            </ScrollView>

            {imagePath !== '' && !busy ? (
              <Text className="poster-done">
                <Icon name="check" size={13} /> 已准备好高清长图，可保存到图册
              </Text>
            ) : null}

            <View className="sheet__ops">
              <View
                className={`btn btn--ghost sheet__op poster-op ${busy ? 'btn--busy' : ''}`}
                onClick={busy ? undefined : () => void renderPoster()}
              >
                <Icon name="edit" size={14} />
                重新生成
              </View>
              <View
                className={`btn btn--ghost sheet__op poster-op ${busy ? 'btn--busy' : ''}`}
                onClick={busy ? undefined : () => void shareToFriend()}
              >
                <Icon name="share" size={14} />
                转发给好友
              </View>
              <View
                className={`btn sheet__op poster-op ${busy ? 'btn--busy' : ''}`}
                onClick={busy ? undefined : () => void saveToAlbum()}
              >
                <Icon name="download" size={14} />
                保存到图册
              </View>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}
