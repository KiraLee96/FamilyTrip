/**
 * 行程长图分享弹层（多端同构）
 * ============================================================================
 * 用户需求（2026-10-26 第 4 条）：
 *   「行程已结束可以分享行程（主要是行程的安排，做成一个长图分享，
 *     但不能再分享邀请码加入行程了）」
 *
 * 职责边界：
 *   · 本组件只负责「取数 → 画布 → 导出图片 → 保存/分享」；
 *   · 排版与绘制在 `utils/tripPoster`（纯逻辑，可单测）；
 *   · 不出现任何邀请码 / 加入链接 —— 结束的行程只分享回忆，不招募同行者。
 *
 * 双端差异（只在这一层分流，绘制逻辑共用）：
 *   · 小程序：`<Canvas type="2d">` 同层渲染 + canvasToTempFilePath；
 *     「分享」优先 showShareImageMenu，失败降级保存相册。
 *   · H5：DOM canvas 2d + toDataURL，下载 a[download]。
 *
 * 🔴 画布必须留在可视区：小程序的 canvas 移出屏幕（left:-9999px）
 *    会出现「绘制成功但截图为空白」的已知问题，所以这里用 transform: scale
 *    等比缩到容器宽度内显示，而不是藏起来。
 *
 * 🔴 小程序必须用 type="2d"，不能用老版 createCanvasContext：
 *    老版 canvas 是**原生组件**，官方限制写得很清楚 ——「不能在父级节点使用
 *    overflow: hidden 来裁剪原生组件的显示区域」，层级也永远在最上面。
 *    结果就是长图不认弹层的边界、也不跟着预览区滚：它一路盖住「长图已生成」
 *    和底部三个按钮，看起来像「长图没嵌进弹层里」（2026-12-04 真机反馈 #20）。
 *    `type="2d"` 走同层渲染，和普通节点一样被裁剪、被滚动，绘制 API 也与 H5 一致。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, Input, ScrollView, Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';

import { api } from '../api/index';
import type { ItineraryItem } from '../api/types';
import { Icon } from './Icon';
import { Loading } from './Loading';
import { useAsync } from '../hooks/useAsync';
import { shortDate, weekday } from './shared';
import { tripDayNo } from '../utils/dateRange';
import {
  albumSaveFailureText,
  exportFailureText,
  isAlbumAuthDenied,
  isPrivacyScopeMissing,
  isUserCancel,
  shareFailureText,
} from '../utils/posterShare';
import {
  POSTER_WIDTH,
  clampItems,
  drawPoster,
  estimateHeight,
  type PosterData,
  type PosterDay,
  type PosterPainter,
} from '../utils/tripPoster';

const IS_WEAPP = process.env.TARO_ENV === 'weapp';
const CANVAS_ID = 'trip-poster';

/** 统一短提示（toast 会被截断，只放一句话；长说明走 showModal） */
function toast(title: string, icon: 'none' | 'success' = 'none'): void {
  void Taro.showToast({ title, icon });
}

/**
 * 小程序基础库能力探测：`showShareImageMenu` 2.14.4 起才有。
 * 直接调用在旧基础库上是 TypeError，原先会被 catch 成「不支持」再走同样会失败的保存，
 * 用户只看到一句一闪而过的 toast —— 现在先探测，再给明确的「保存后转发」出口。
 */
function canUseShareImageMenu(): boolean {
  try {
    const canIUse = (Taro as unknown as { canIUse?: (api: string) => boolean }).canIUse;
    return typeof canIUse === 'function' ? canIUse('showShareImageMenu') : true;
  } catch {
    return true;
  }
}

/**
 * 给异步操作加超时。
 * 🔴 个别基础库在弹层刚出现时 `ctx.draw` 的回调不回来，此前会永远停在
 * 「生成中…」：三个按钮全灰、点了没反应，正是反馈里「操作无响应」的一种形态。
 * 超时后不再干等，直接尝试导出；真导出失败会落到明确提示。
 */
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

/** 安排时间文案：有起止显示区间，否则单点（与详情页 timeText 同口径） */
function timeText(it: ItineraryItem): string {
  if (it.startTime !== undefined && it.endTime !== undefined) {
    return `${it.startTime}-${it.endTime}`;
  }
  return it.startTime ?? it.endTime ?? '';
}

/** 把扁平安排按日期分组，组内按时间/order 排序 */
export function groupByDay(items: ItineraryItem[], startDate?: string): PosterDay[] {
  const map = new Map<string, ItineraryItem[]>();
  for (const it of items) {
    const list = map.get(it.date);
    if (list) list.push(it);
    else map.set(it.date, [it]);
  }
  const dates = [...map.keys()].sort();
  const start = startDate ?? dates[0] ?? '';

  return dates.map((date, i) => {
    const dayNo = tripDayNo(date, start) ?? i + 1;
    const list = [...(map.get(date) ?? [])].sort((a, b) => {
      const ta = a.startTime ?? '';
      const tb = b.startTime ?? '';
      if (ta !== tb) return ta < tb ? -1 : 1;
      return a.sortOrder - b.sortOrder;
    });
    return {
      label: `Day ${dayNo}`,
      date: `${shortDate(date)} ${weekday(date)}`,
      items: list.map((it) => ({
        ...(timeText(it) !== '' ? { time: timeText(it) } : {}),
        title: it.title,
        ...(it.location !== undefined && it.location !== '' ? { location: it.location } : {}),
      })),
    };
  });
}

/**
 * 小程序 `<Canvas type="2d">` 的节点（SelectorQuery 拿到的那个）。
 * 只声明这里真正用到的部分：宽高、取 2d 上下文、等一帧。
 */
interface WeappCanvasNode {
  width: number;
  height: number;
  getContext(type: '2d'): unknown;
  requestAnimationFrame?(cb: () => void): number;
}

/**
 * 等小程序的 canvas 节点出现（`type="2d"` 必须走 SelectorQuery 拿节点）。
 * 与 H5 同理：弹层刚挂载时节点可能还没就绪，直接取会拿到 undefined。
 */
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

const FONT_STACK = '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';

/**
 * 小程序端字体：只写通用族名。
 * 2d canvas 的 `ctx.font` 按 CSS font 简写解析，个别机型解析不了带引号的字体栈时
 * 会把字号一起丢掉（回落到默认 10px），长图会整张错版 —— 宁可少写族名。
 */
const WEAPP_FONT_STACK = 'sans-serif';

/**
 * 等 H5 的真 `<canvas>` 出现。
 * ============================================================================
 * 🔴 Taro H5 的 `<Canvas>` 渲染成自定义元素 `<taro-canvas-core id="...">`，
 *    真正的 `<canvas>` 是它**后续挂进去**的子节点。两条实测结论（2026-10-27）：
 *      1. 直接对 id 元素调 getContext → `d.getContext is not a function`；
 *      2. 在首次 effect 里取子 canvas → 有时为 null（Taro 尚未完成内部挂载），
 *         表现为「画布未就绪」。
 *    所以这里轮询等它出现，而不是假设 DOM 已完备。
 */
async function waitForCanvas(timeoutMs = 2500): Promise<HTMLCanvasElement> {
  const started = Date.now();
  for (;;) {
    const host = document.getElementById(CANVAS_ID);
    // 是原生 canvas 就直接用；否则往包装元素里找
    const found = host instanceof HTMLCanvasElement ? host : host?.querySelector('canvas');
    // html canvas 与 querySelector('canvas') 的结果已收窄为 HTMLCanvasElement | null | undefined
    if (found !== null && found !== undefined) return found;
    if (Date.now() - started > timeoutMs) throw new Error('画布未就绪，请重试');
    await new Promise<void>((r) => {
      setTimeout(r, 60);
    });
  }
}

/**
 * 2d canvas → 统一绘制适配器（H5 的真 canvas 与小程序同层 canvas 共用）。
 * `fontStack` 只在字体栈上有区别：小程序端见 WEAPP_FONT_STACK 的说明。
 */
function webPainter(ctx: CanvasRenderingContext2D, fontStack: string = FONT_STACK): PosterPainter {
  return {
    rect: (x, y, w, h, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    },
    text: (content, x, y, o) => {
      ctx.fillStyle = o.color;
      ctx.font = `${o.bold === true ? 'bold ' : ''}${o.size}px ${fontStack}`;
      ctx.fillText(content, x, y);
    },
    measure: (content, size, bold) => {
      ctx.font = `${bold === true ? 'bold ' : ''}${size}px ${fontStack}`;
      return ctx.measureText(content).width;
    },
    line: (x1, y1, x2, y2, color, width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    },
  };
}

/**
 * 把行程与安排组装成海报数据。
 * 顺带算上「被截断的条数」，让底部提示有据可依（不是拍脑袋写的）。
 */
function buildPosterData(
  title: string,
  dateText: string,
  destinations: string,
  items: ItineraryItem[],
  startDate: string | undefined,
): { data: PosterData; dropped: number; total: number } {
  const days = groupByDay(items, startDate);
  const base: PosterData = {
    title,
    dateText,
    destText: destinations,
    days,
    generatedAt: `生成于 ${shortDate(new Date().toISOString().slice(0, 10))}`,
  };
  const { data, dropped } = clampItems(base);
  return { data, dropped, total: items.length };
}

export function TripPosterSheet({
  tripId,
  tripTitle,
  onClose,
}: {
  tripId: string;
  tripTitle: string;
  onClose: () => void;
}) {
  const q = useAsync(
    useCallback(() => api.listItineraries(tripId), [tripId]),
    [tripId],
  );
  const trip = useAsync(
    useCallback(() => api.getTrip(tripId), [tripId]),
    [tripId],
  );

  /** 画布高度（估算，绘制前必须定下来） */
  const [height, setHeight] = useState(1200);
  /** 已生成的临时图片路径 / dataURL */
  const [imagePath, setImagePath] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  /** 缩放比：750 逻辑宽等比缩到可视区 */
  const [scale, setScale] = useState(0.46);
  const drewRef = useRef(false);
  /**
   * 封面标题（2026-11-19 需求：允许自定义）。
   * 默认取行程标题；用户编辑过后不再被异步 loading 的 trip.title 覆盖。
   */
  const [coverTitle, setCoverTitle] = useState(tripTitle);
  const titleTouchedRef = useRef(false);
  const setTitle = (v: string) => {
    titleTouchedRef.current = true;
    setCoverTitle(v);
  };

  const items = q.data ?? [];
  const t = trip.data;

  // 行程标题异步到位后同步为默认值；仅在用户未编辑过时生效
  useEffect(() => {
    if (!titleTouchedRef.current && tripTitle !== '' && tripTitle !== coverTitle) {
      setCoverTitle(tripTitle);
    }
  }, [tripTitle]);

  // 视口宽度 → 缩放比（一次计算，避免每帧量 DOM）
  useEffect(() => {
    try {
      const w = Taro.getSystemInfoSync().windowWidth || 375;
      const box = Math.min(w - 56, 520);
      setScale(Math.max(0.3, Math.min(1, box / POSTER_WIDTH)));
    } catch {
      setScale(0.46);
    }
  }, []);

  // 数据到位后算高度
  /**
   * 长图实际高度（数据变化后重算）。画布尺寸、导出尺寸都以它为准。
   * 🔴 不能直接用初始 state（1200）画：数据比初始估值长时，会把长图底部截掉。
   */
  const neededHeight = useMemo(() => {
    if (t === undefined) return 0;
    const { data } = buildPosterData(t.title, '', '', items, t.startDate ?? undefined);
    return estimateHeight(data);
  }, [t, items]);

  useEffect(() => {
    if (neededHeight === 0) return;
    setHeight(neededHeight);
    drewRef.current = false;
    setImagePath('');
  }, [neededHeight]);

  /** 执行绘制 + 导出图片 */
  const render = useCallback(async () => {
    if (t === undefined) return;
    setErr('');
    setBusy(true);
    try {
      const dateText = [t.startDate, t.endDate].filter(Boolean).join(' ~ ');
      const destinations = (t.destinations ?? []).map((d) => d.name).join(' · ');
      const { data } = buildPosterData(
        coverTitle.trim() === '' ? t.title : coverTitle.trim(),
        dateText === '' ? '日期待定' : dateText,
        destinations,
        items,
        t.startDate ?? undefined,
      );

      if (IS_WEAPP) {
        const node = await waitForWeappCanvas();
        // 2d canvas 的绘制坐标系由 node.width/height（像素）决定，CSS 只影响显示，
        // 所以这里保持 750 逻辑宽（与 H5 的坐标系一致），外层用 transform 缩给用户看。
        node.width = POSTER_WIDTH;
        node.height = height;
        const ctx = node.getContext('2d') as CanvasRenderingContext2D | null;
        if (ctx === null) throw new Error('当前环境不支持画布导出');
        drawPoster(webPainter(ctx, WEAPP_FONT_STACK), data);
        // 2d canvas 是同步绘制，但仍等一帧再截图：个别机型立刻截图会拿到空白
        // （老版 ctx.draw 回调不回来的那批机型，症状一样）
        await new Promise<void>((resolve) => {
          if (typeof node.requestAnimationFrame === 'function') {
            node.requestAnimationFrame(() => resolve());
          } else {
            setTimeout(resolve, 30);
          }
        });
        const res = await withTimeout(
          Taro.canvasToTempFilePath({
            canvas: node as unknown as NonNullable<
              Parameters<typeof Taro.canvasToTempFilePath>[0]['canvas']
            >,
            x: 0,
            y: 0,
            width: POSTER_WIDTH,
            height,
            destWidth: POSTER_WIDTH,
            destHeight: height,
          }),
          10000,
        );
        setImagePath(res.tempFilePath);
      } else {
        const el = await waitForCanvas();
        // 2x 渲染，手机上看字更实（750 逻辑宽 → 1500 物理像素）
        const dpr = 2;
        el.width = POSTER_WIDTH * dpr;
        el.height = height * dpr;
        // 🔴 属性改完必须把显示尺寸交回 CSS：默认 canvas 会按属性尺寸（1500px）
        //    直接渲染，把容器撑爆。这里显式 width:100%/height:auto 让浏览器等比缩放。
        el.style.width = '100%';
        el.style.height = 'auto';
        el.style.display = 'block';
        // Taro 的包装元素（taro-canvas-core）也要跟着撑满，否则高度不跟随内部画布
        const hostEl = document.getElementById(CANVAS_ID);
        if (hostEl !== null && hostEl !== el) {
          hostEl.style.width = '100%';
          hostEl.style.height = 'auto';
        }
        const ctx = el.getContext('2d');
        if (ctx === null) throw new Error('当前环境不支持画布导出');
        ctx.scale(dpr, dpr);
        drawPoster(webPainter(ctx), data);
        setImagePath(el.toDataURL('image/png'));
      }
      drewRef.current = true;
    } catch {
      setErr(exportFailureText());
    } finally {
      setBusy(false);
    }
  }, [t, items, height, coverTitle]);

  // 数据就绪后自动生成一次
  useEffect(() => {
    if (t === undefined || q.loading || neededHeight === 0) return;
    // 高度还没同步到画布前先不画，否则会按初始 1200 的高度绘制，长图底部被截掉
    if (height !== neededHeight) return;
    if (drewRef.current) return;
    void render();
  }, [t, q.loading, height, neededHeight, render]);

  /** 弹一句说明；弹窗不可用时退回 toast，保证「一定有反馈」 */
  const notice = async (title: string, content: string): Promise<void> => {
    try {
      await Taro.showModal({ title, content, showCancel: false, confirmText: '知道了' });
    } catch {
      toast(title);
    }
  };

  /** 保存到相册（小程序）/ 下载（H5） */
  const save = async (): Promise<void> => {
    if (busy) return;
    if (imagePath === '') {
      toast('长图还没生成好，请稍候再试');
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
          // 小程序后台没声明「相册（仅写入）」：用户去手机设置也没用，别误导
          await notice('暂时存不进相册', albumSaveFailureText(e));
          return;
        }
        if (isAlbumAuthDenied(e)) {
          // 微信的授权框只弹一次；此前拒绝过就每次直接 fail —— 必须给「去设置」的出口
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
            /* 拿不到设置页就继续重试一次，由重试结果兜底 */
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
    // H5：<a download> 必须挂进文档再点（游离节点在 Safari 上不触发下载）
    try {
      const name = `${coverTitle.trim() === '' ? tripTitle : coverTitle.trim()}-行程长图.png`;
      const a = document.createElement('a');
      a.href = imagePath;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      toast('已开始下载');
    } catch {
      await notice('下载没有成功', '可以稍后重试，或先把长图截屏保存。');
    }
  };

  /** 「先保存再转发」出口：转发不可用/失败时给用户一个能继续的按钮 */
  const offerSaveInstead = async (title: string, content: string): Promise<void> => {
    try {
      const res = await Taro.showModal({
        title,
        content,
        confirmText: '保存图片',
        cancelText: '知道了',
      });
      if (res.confirm) await save();
    } catch {
      toast('可以点「保存」把长图存到相册');
    }
  };

  /** 分享图片（小程序走微信分享面板；H5 优先系统分享面板，不支持则引导保存） */
  const share = async (): Promise<void> => {
    if (busy) return;
    if (imagePath === '') {
      toast('长图还没生成好，请稍候再试');
      return;
    }
    if (IS_WEAPP) {
      if (!canUseShareImageMenu()) {
        await offerSaveInstead(
          '当前微信版本不能直接转发长图',
          '可以先把长图保存到相册，再从相册转发给微信好友。',
        );
        return;
      }
      try {
        // 基础库 2.14.4+；可发给微信好友/朋友圈
        await Taro.showShareImageMenu({ path: imagePath });
      } catch (e: unknown) {
        if (isUserCancel(e)) return; // 打开了面板又关掉，属于正常操作
        await offerSaveInstead('转发没有成功', shareFailureText(e));
      }
      return;
    }
    // H5：Web Share API 调起系统分享面板（手机浏览器可用，需用户手势+https）
    // 🔴 DOM lib 已内置 Navigator.share/canShare，签名以 ShareData 为准；
    //    files 字段在 TS 5.6 的 ShareData 中可能缺席，故用结构化断言而非扩展 Navigator。
    if (typeof navigator.share !== 'function') {
      await offerSaveInstead(
        '当前浏览器不能直接分享长图',
        '可以先把长图保存下来，再发给微信好友。',
      );
      return;
    }
    try {
      // dataURL → Blob → File，走系统分享面板发送图片
      const res = await fetch(imagePath);
      const blob = await res.blob();
      const file = new File([blob], `${coverTitle || tripTitle}-行程长图.png`, {
        type: 'image/png',
      });
      const shareData = { files: [file], title: coverTitle || tripTitle };
      if (typeof navigator.canShare === 'function' && !navigator.canShare(shareData)) {
        throw new Error('files 分享不可用');
      }
      await navigator.share(shareData);
    } catch (e: unknown) {
      if (isUserCancel(e)) return;
      await offerSaveInstead('分享没有成功', shareFailureText(e));
    }
  };

  const loading = q.loading || trip.loading;

  return (
    <View className="sheet-root">
      <View className="sheet-mask" onClick={onClose} />
      <View className="sheet sheet--tall">
        <View className="sheet__head">
          <Text className="sheet__title">行程长图</Text>
          <View className="sheet__close" onClick={onClose}>
            <Icon name="close" size={16} />
          </View>
        </View>

        {loading ? (
          <Loading text="正在整理行程…" />
        ) : (
          <>
            {/*
              生成失败：提示放在滚动区之外，保证「错误原因 + 重新生成」始终可见，
              不会因为长图把弹层撑高而被推到看不见的地方。
            */}
            {err !== '' ? (
              <View className="poster-err">
                <Text className="poster-err__text">{err}</Text>
                <View
                  className={`poster-err__retry${busy ? ' poster-err__retry--busy' : ''}`}
                  onClick={busy ? undefined : () => void render()}
                >
                  重新生成
                </View>
              </View>
            ) : null}

            {/*
              预览区可上下滚动（2026-12-04 反馈 #18：长图滑不动）。
              头部与底部按钮固定，只有中间内容滚动 —— 长图再长也能滑到底看到完整内容。
            */}
            <ScrollView scrollY className="poster-sheet__body">
              <Text className="sheet__hint poster-hint">
                仅含行程安排，不含邀请码 —— 未完成也能分享计划
              </Text>

              {/* 封面标题可自定义（2026-11-19）；留空则回退行程原标题 */}
              <View className="field poster-title-field">
                <Text className="field__label">封面标题</Text>
                <Input
                  className="input"
                  value={coverTitle}
                  onInput={(e) => setTitle(e.detail.value)}
                  placeholder="给这张长图起个标题"
                  maxlength={40}
                />
              </View>

              {/*
                画布本身就是预览 —— 不再额外渲染一张 <Image>。
                🔴 此前 canvas + 导出图片各显示一份，用户看到「两张一模一样的图」，
                   像出了 bug（2026-10-27 验收截图发现）。

                两端尺寸策略不同（画布坐标系的行为差异，不是风格差异）：
                  · H5：canvas 的绘制坐标系由 width/height **属性**决定，CSS 只影响显示。
                        所以属性给 750×H，样式给 width:100%/height:auto，浏览器自动等比缩放
                        —— 不需要算 scale，也不会算错（此前就是按 windowWidth 猜 334，
                        而容器实测只有 274，右边 60px 被裁）。
                  · 小程序：`type="2d"` 走同层渲染（见文件头），绘制坐标系同样由
                        node.width/height 决定；这里用 style 给 750px + transform 缩放，
                        和 H5 一样只影响显示，导出尺寸仍按 750 逻辑宽。
              */}
              <View
                className="poster-sheet__canvas-box"
                style={IS_WEAPP ? { height: height * scale + 2 } : undefined}
              >
                <View
                  style={
                    IS_WEAPP
                      ? {
                          width: `${POSTER_WIDTH}px`,
                          height: `${height}px`,
                          transform: `scale(${scale})`,
                          transformOrigin: 'top left',
                        }
                      : { width: '100%' }
                  }
                >
                  <Canvas
                    type="2d"
                    // type="2d" 只需要 id，canvas-id 是老版接口的入口，两者别同时给
                    canvasId={IS_WEAPP ? undefined : CANVAS_ID}
                    id={CANVAS_ID}
                    style={
                      IS_WEAPP
                        ? { width: `${POSTER_WIDTH}px`, height: `${height}px` }
                        : { width: '100%', height: 'auto', display: 'block' }
                    }
                  />
                </View>
              </View>
            </ScrollView>

            {imagePath !== '' && !busy ? (
              <Text className="poster-done">
                <Icon name="check" size={13} /> 长图已生成，可直接分享或保存
              </Text>
            ) : null}

            <View className="sheet__ops">
              <View
                className={`btn btn--ghost sheet__op poster-op ${busy ? 'btn--busy' : ''}`}
                onClick={busy ? undefined : () => void render()}
              >
                <Icon name="edit" size={14} />
                {busy ? '生成中…' : '重新生成'}
              </View>
              {/*
                🔴 按钮只在「生成中」时不可点；长图没生成好时也要给反馈
                （此前 imagePath 为空就挂空 onClick，用户点了完全没反应）。
              */}
              <View
                className={`btn sheet__op poster-op ${busy ? 'btn--busy' : ''}`}
                onClick={busy ? undefined : () => void share()}
              >
                <Icon name="share" size={14} />
                分享
              </View>
              <View
                className={`btn btn--ghost sheet__op poster-op ${busy ? 'btn--busy' : ''}`}
                onClick={busy ? undefined : () => void save()}
              >
                <Icon name="download" size={14} />
                保存
              </View>
            </View>
          </>
        )}
      </View>
    </View>
  );
}
