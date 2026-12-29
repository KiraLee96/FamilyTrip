/**
 * 安排添加 / 编辑底部弹层（ItineraryEditorSheet）
 * ============================================================================
 * 相比旧版原地撑开的长卡片，交互优化聚焦三点：
 *   1. 底部抽屉 + 固定吸底操作栏：焦点集中，填完随时一点保存，不用一路往下滑；
 *   2. 行程日期一键横滑胶囊 + 常用时段/时长快捷点选：少翻原生滚轮；
 *   3. 渐进式分层：常用字段一屏呈现，低频图文正文块默认折叠收纳，术语全面口语化。
 *
 * 与既有后端契约 100% 兼容（新增走 POST /itineraries，编辑走 PATCH CAS 更新）。
 */

import { useCallback, useMemo, useState } from 'react';
import { Image, Input, Picker, ScrollView, Text, Textarea, View } from '@tarojs/components';
import Taro from '@tarojs/taro';

import { api } from '../api/index';
import type { ItineraryBlock, ItineraryItem, TransportMode } from '../api/types';
import { Icon, TRANSPORT_ICON } from './Icon';
import { TRANSPORT_LABEL, TRANSPORT_MODES } from '../utils/constants';
import {
  MAX_BATCH_SLOTS,
  cleanItineraryBlocks,
  draftTimeText,
  draftToCreateInput,
  nextSlotDefaults,
  type ItineraryDraft,
} from '../utils/itineraryBatch';
import {
  BLOCK_META,
  DURATION_PRESETS,
  QUICK_SCENES,
  TIME_PRESETS,
  addMinutesToClock,
  buildTripDayOptions,
  formatDurationLabel,
  isEndTimeInvalid,
  parseClockMinutes,
  type QuickScene,
} from '../utils/itineraryForm';
import { describeChooseLocationFailure, runLocationPicker } from '../utils/locationPicker';
import { pickAndUploadPhotos } from '../utils/upload';

const IS_WEAPP = process.env.TARO_ENV === 'weapp';
const MAX_BLOCKS = 20;

/** 图片块缩略图（编辑态）：本地路径 > 服务端 url > 占位图标 */
function BlockThumb({
  assetId,
  url,
  paths,
}: {
  assetId?: string;
  url?: string;
  paths: Record<string, string>;
}) {
  const src = (assetId !== undefined ? paths[assetId] : undefined) ?? url ?? '';
  return src !== '' ? (
    <Image className="blk-edit__thumb" src={src} mode="aspectFill" />
  ) : (
    <View className="blk-edit__thumb blk-edit__thumb--ph">
      <Icon name="camera" size={18} />
    </View>
  );
}

export interface ItineraryEditorSheetProps {
  tripId: string;
  familyId: string;
  /** 行程起始与结束日期，用于生成「第1天 10/01」快捷横滑条 */
  tripStartDate?: string;
  tripEndDate?: string;
  /** 已有安排的日期集合，便于快速选到同一天 */
  existingDates?: string[];
  /** 新增态初始选中的日期 */
  defaultDate: string;
  /** 编辑态传入原条目；为空表示新增 */
  item?: ItineraryItem;
  /** 本会话已上传图片的本地路径（assetId → tempFilePath） */
  localImages: Record<string, string>;
  onImageUploaded: (assetId: string, localPath: string) => void;
  onDone: () => void;
  onCancel: () => void;
}

export function ItineraryEditorSheet({
  tripId,
  familyId,
  tripStartDate,
  tripEndDate,
  existingDates = [],
  defaultDate,
  item,
  localImages,
  onImageUploaded,
  onDone,
  onCancel,
}: ItineraryEditorSheetProps) {
  const [title, setTitle] = useState(item?.title ?? '');
  const [sceneId, setSceneId] = useState<string>('');
  const [date, setDate] = useState(item?.date ?? defaultDate);
  const [time, setTime] = useState(item?.startTime ?? '09:00');
  const [endTime, setEndTime] = useState(item?.endTime ?? '');
  const [location, setLocation] = useState(item?.location ?? '');
  const [note, setNote] = useState(item?.note ?? '');
  const [transport, setTransport] = useState<TransportMode | ''>(item?.transport ?? '');
  const [lat, setLat] = useState<number | undefined>(item?.lat);
  const [lng, setLng] = useState<number | undefined>(item?.lng);
  const [blocks, setBlocks] = useState<ItineraryBlock[]>(item?.blocks ?? []);
  /** 高级图文详情默认折叠；编辑态已有正文块时自动展开 */
  const [moreOpen, setMoreOpen] = useState((item?.blocks?.length ?? 0) > 0);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  /** 每次暂存后轻推 ScrollView 回到顶部 */
  const [scrollTop, setScrollTop] = useState(0);

  /** 新增态的待保存草稿列表 */
  const [pending, setPending] = useState<ItineraryDraft[]>([]);

  const dayOptions = useMemo(
    () =>
      buildTripDayOptions({
        startDate: tripStartDate,
        endDate: tripEndDate,
        existingDates,
        selectedDate: date,
      }),
    [tripStartDate, tripEndDate, existingDates, date],
  );

  const activeScene = useMemo(() => QUICK_SCENES.find((s) => s.id === sceneId), [sceneId]);

  const durationText = useMemo(() => formatDurationLabel(time, endTime), [time, endTime]);
  const endInvalid = useMemo(() => isEndTimeInvalid(time, endTime), [time, endTime]);

  /** 切换开始时间：如果原本有合法时长，顺手按原时长平移结束时间，避免手动重调 */
  const changeStartTime = useCallback(
    (nextStart: string) => {
      setTime(nextStart);
      if (endTime !== '') {
        const oldS = parseClockMinutes(time);
        const oldE = parseClockMinutes(endTime);
        if (oldS !== null && oldE !== null && oldE > oldS) {
          setEndTime(addMinutesToClock(nextStart, oldE - oldS));
        }
      }
      setErr('');
    },
    [time, endTime],
  );

  /** 点选场景快捷标签：只做温和辅助（改提示文案、补默认时长/交通），不覆盖已填标题 */
  const selectScene = useCallback(
    (scene: QuickScene) => {
      if (sceneId === scene.id) {
        setSceneId('');
        return;
      }
      setSceneId(scene.id);
      if (endTime === '' && scene.defaultDurationMin !== undefined) {
        setEndTime(addMinutesToClock(time, scene.defaultDurationMin));
      }
      if (transport === '' && scene.suggestedTransport !== undefined) {
        setTransport(scene.suggestedTransport);
      }
    },
    [sceneId, endTime, time, transport],
  );

  const pickLocation = useCallback(async () => {
    const result = await runLocationPicker({
      isWeapp: IS_WEAPP,
      isPrivacyApiAvailable: () => typeof Taro.requirePrivacyAuthorize === 'function',
      requirePrivacyAuthorize: () =>
        new Promise<void>((resolve, reject) => {
          Taro.requirePrivacyAuthorize({
            success: () => resolve(),
            fail: (e) => reject(new Error(e.errMsg)),
          });
        }),
      getSetting: async () => {
        const res = await Taro.getSetting();
        return { authSetting: { 'scope.userLocation': res.authSetting['scope.userLocation'] } };
      },
      authorize: (scope) => Taro.authorize({ scope }),
      chooseLocation: async () => {
        const res = await Taro.chooseLocation({});
        return { name: res.name, latitude: res.latitude, longitude: res.longitude };
      },
    });

    if (result.ok) {
      if (result.name !== '') {
        setLocation(result.name);
        // 标题还没填时，顺手把地点名填入标题，少打一遍字
        setTitle((prev) => (prev.trim() === '' ? result.name : prev));
      }
      setLat(result.lat);
      setLng(result.lng);
      return;
    }
    const hint = describeChooseLocationFailure(result.kind, result.errMsg);
    if (hint !== '') void Taro.showToast({ title: hint, icon: 'none' });
  }, []);

  // ---- 正文块编辑 ----

  const addTextBlock = (type: 'text' | 'quote' | 'code'): void => {
    if (blocks.length >= MAX_BLOCKS) {
      void Taro.showToast({ title: `更多内容最多添 ${MAX_BLOCKS} 项`, icon: 'none' });
      return;
    }
    setBlocks((prev) => [...prev, { type, text: '' }]);
  };

  const addLinkBlock = (): void => {
    if (blocks.length >= MAX_BLOCKS) {
      void Taro.showToast({ title: `更多内容最多添 ${MAX_BLOCKS} 项`, icon: 'none' });
      return;
    }
    setBlocks((prev) => [...prev, { type: 'link', text: '', url: '' }]);
  };

  const addImageBlock = useCallback(async () => {
    if (blocks.length >= MAX_BLOCKS) {
      void Taro.showToast({ title: `更多内容最多添 ${MAX_BLOCKS} 项`, icon: 'none' });
      return;
    }
    setUploading(true);
    try {
      const added = await pickAndUploadPhotos(tripId);
      for (const p of added) {
        onImageUploaded(p.asset.id, p.localPath);
      }
      setBlocks((prev) => [
        ...prev,
        ...added.map((p): ItineraryBlock => ({ type: 'image', assetId: p.asset.id })),
      ]);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : '照片上传失败，请重试');
    } finally {
      setUploading(false);
    }
  }, [blocks.length, tripId, onImageUploaded]);

  const setBlockText = (idx: number, text: string): void => {
    setBlocks((prev) => prev.map((b, i) => (i === idx && b.type !== 'image' ? { ...b, text } : b)));
  };

  const setBlockUrl = (idx: number, url: string): void => {
    setBlocks((prev) => prev.map((b, i) => (i === idx && b.type === 'link' ? { ...b, url } : b)));
  };

  const setBlockCaption = (idx: number, caption: string): void => {
    setBlocks((prev) =>
      prev.map((b, i) => (i === idx && b.type === 'image' ? { ...b, caption } : b)),
    );
  };

  const removeBlock = (idx: number): void => {
    setBlocks((prev) => prev.filter((_, i) => i !== idx));
  };

  const moveBlock = (idx: number, dir: -1 | 1): void => {
    setBlocks((prev) => {
      const to = idx + dir;
      if (to < 0 || to >= prev.length) return prev;
      const next = [...prev];
      const a = next[idx];
      const b = next[to];
      if (a === undefined || b === undefined) return prev;
      next[idx] = b;
      next[to] = a;
      return next;
    });
  };

  // ---- 批量暂存与回填 ----

  const makeDraft = useCallback(
    (): ItineraryDraft => ({
      title: title.trim(),
      date,
      time,
      endTime,
      location,
      note,
      transport,
      lat,
      lng,
      blocks,
    }),
    [title, date, time, endTime, location, note, transport, lat, lng, blocks],
  );

  const applyDraft = useCallback((d: ItineraryDraft) => {
    setTitle(d.title);
    setDate(d.date);
    setTime(d.time);
    setEndTime(d.endTime);
    setLocation(d.location);
    setNote(d.note);
    setTransport(d.transport);
    setLat(d.lat);
    setLng(d.lng);
    setBlocks(d.blocks);
    setMoreOpen(d.blocks.length > 0);
    setErr('');
  }, []);

  /** 点击暂存草稿：拉回表单修改；若当前表单已填了标题，则顺手交换进暂存区不丢内容 */
  const editPendingDraft = useCallback(
    (idx: number) => {
      const target = pending[idx];
      if (target === undefined) return;
      if (title.trim() !== '' && isEndTimeInvalid(time, endTime)) {
        setErr('请先修正当前结束时间，再切换编辑其他草稿');
        return;
      }
      const currentHasData = title.trim() !== '';
      const currentDraft = currentHasData ? makeDraft() : null;
      setPending((prev) => {
        const next = prev.filter((_, i) => i !== idx);
        return currentDraft !== null ? [...next, currentDraft] : next;
      });
      applyDraft(target);
      setScrollTop((v) => (v === 0 ? 1 : 0));
    },
    [pending, title, time, endTime, makeDraft, applyDraft],
  );

  const stageCurrent = useCallback(() => {
    if (title.trim() === '') {
      setErr('先写一下安排名称，再加下一条');
      return;
    }
    if (isEndTimeInvalid(time, endTime)) {
      setErr('结束时间要晚于开始时间');
      return;
    }
    if (pending.length >= MAX_BATCH_SLOTS) {
      void Taro.showToast({ title: `一次最多保存 ${MAX_BATCH_SLOTS} 条安排`, icon: 'none' });
      return;
    }
    const draft = makeDraft();
    setPending((prev) => [...prev, draft]);
    const next = nextSlotDefaults(draft);
    setTitle('');
    setSceneId('');
    setDate(next.date);
    setTime(next.time);
    setEndTime('');
    setLocation('');
    setNote('');
    setTransport('');
    setLat(undefined);
    setLng(undefined);
    setBlocks([]);
    setMoreOpen(false);
    setErr('');
    setScrollTop((v) => (v === 0 ? 1 : 0));
    void Taro.showToast({ title: '已暂存，可继续加下一条', icon: 'none' });
  }, [title, time, endTime, pending.length, makeDraft]);

  const unsavedCount = pending.length + (title.trim() !== '' ? 1 : 0);

  const cancel = useCallback(() => {
    if (busy) return;
    if (item !== undefined || unsavedCount === 0) {
      onCancel();
      return;
    }
    void Taro.showModal({
      title: '放弃这次添加？',
      content: `还有 ${unsavedCount} 条安排没保存。`,
      confirmText: '放弃',
      confirmColor: '#e5484d',
    }).then((res) => {
      if (res.confirm) onCancel();
    });
  }, [busy, item, unsavedCount, onCancel]);

  const submit = useCallback(async () => {
    if (title.trim() !== '' && isEndTimeInvalid(time, endTime)) {
      setErr('结束时间要晚于开始时间');
      return;
    }

    const finalBlocks = cleanItineraryBlocks(blocks);

    // 编辑态：单条 CAS 更新
    if (item) {
      if (title.trim() === '') {
        setErr('请填写安排名称');
        return;
      }
      const startAt = `${date}T${time}`;
      const endAt = endTime === '' ? '' : `${date}T${endTime}`;
      setBusy(true);
      setErr('');
      try {
        await api.updateItineraryItem(item.id, {
          version: item.version,
          title: title.trim(),
          startAt,
          endAt: endAt === '' ? null : endAt,
          location: location.trim() === '' ? null : location.trim(),
          note: note.trim() === '' ? null : note.trim(),
          blocks: finalBlocks,
          lat: lat ?? null,
          lng: lng ?? null,
          transport: transport === '' ? null : transport,
        });
        onDone();
      } catch (e: unknown) {
        setErr(e instanceof Error ? e.message : '保存失败');
      } finally {
        setBusy(false);
      }
      return;
    }

    // 新增态：暂存列表 + 当前表单
    const drafts = [...pending, ...(title.trim() !== '' ? [makeDraft()] : [])];
    if (drafts.length === 0) {
      setErr('请填写安排名称');
      return;
    }
    if (drafts.length > MAX_BATCH_SLOTS) {
      setErr(`一次最多保存 ${MAX_BATCH_SLOTS} 条安排`);
      return;
    }

    setBusy(true);
    setErr('');
    let saved = 0;
    try {
      for (const draft of drafts) {
        await api.createItineraryItem(draftToCreateInput(draft, tripId, familyId));
        saved += 1;
      }
      onDone();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : '保存失败';
      const failed = drafts[saved];
      if (failed !== undefined) applyDraft(failed);
      setPending(drafts.slice(saved + 1));
      setErr(
        saved > 0
          ? `已保存 ${saved} 条，第 ${saved + 1} 条失败：${msg}。剩下的还在，改好后再点保存。`
          : `保存失败：${msg}`,
      );
    } finally {
      setBusy(false);
    }
  }, [
    title,
    date,
    time,
    endTime,
    location,
    note,
    transport,
    lat,
    lng,
    blocks,
    item,
    tripId,
    familyId,
    pending,
    makeDraft,
    applyDraft,
    onDone,
  ]);

  return (
    <View className="sheet-root">
      <View className="sheet-mask" onClick={cancel} />
      <View className="sheet sheet--tall itin-sheet">
        <View className="sheet__head itin-sheet__head">
          <View className="itin-sheet__title-wrap">
            <Text className="sheet__title">{item ? '编辑安排' : '添加安排'}</Text>
            {!item && pending.length > 0 && (
              <Text className="itin-sheet__badge">已暂存 {pending.length} 条</Text>
            )}
          </View>
          <View className="sheet__close" onClick={cancel}>
            <Icon name="close" size={16} />
          </View>
        </View>

        <ScrollView scrollY scrollTop={scrollTop} className="itin-sheet__body">
          {/* 暂存列表：点击可回填修改 */}
          {!item && pending.length > 0 && (
            <View className="batch itin-batch">
              <View className="itin-batch__head">
                <Text className="batch__title">待一起保存（{pending.length} 条）</Text>
                <Text className="itin-batch__tip">点某条可重新编辑</Text>
              </View>
              {pending.map((d, idx) => (
                <View className="batch__row" key={`${idx}-${d.date}-${d.time}-${d.title}`}>
                  <View className="batch__body" onClick={() => editPendingDraft(idx)}>
                    <Text className="batch__time">{draftTimeText(d)}</Text>
                    <Text className="batch__name">{d.title}</Text>
                  </View>
                  <View
                    className="icon-btn icon-btn--danger"
                    onClick={() => setPending((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Icon name="close" size={13} />
                  </View>
                </View>
              ))}
            </View>
          )}

          {/* 1. 安排名称 + 常见场景辅助 */}
          <View className="itin-sec">
            <Text className="itin-sec__label">做什么</Text>
            <View className="itin-title-box">
              <Input
                className="itin-title-box__input"
                value={title}
                onInput={(e) => {
                  setTitle(e.detail.value);
                  if (err !== '') setErr('');
                }}
                placeholder={activeScene?.placeholder ?? '要去哪玩或做什么？如：崂山一日游'}
              />
              {title !== '' && (
                <View className="itin-title-box__clear" onClick={() => setTitle('')}>
                  <Icon name="close" size={12} />
                </View>
              )}
            </View>
            <View className="itin-chips">
              {QUICK_SCENES.map((s) => (
                <Text
                  key={s.id}
                  className={`itin-chip ${sceneId === s.id ? 'itin-chip--on' : ''}`}
                  onClick={() => selectScene(s)}
                >
                  {s.label}
                </Text>
              ))}
            </View>
          </View>

          {/* 2. 哪一天：横向行程日期胶囊 + 其他日期兜底 */}
          <View className="itin-sec">
            <View className="itin-sec__head">
              <Text className="itin-sec__label">哪一天</Text>
              <Text className="itin-sec__val">{date}</Text>
            </View>
            <ScrollView scrollX className="itin-days-scroll" showScrollbar={false}>
              <View className="itin-days">
                {dayOptions.map((opt) => {
                  const active = opt.date === date;
                  return (
                    <View
                      key={opt.date}
                      className={`itin-day ${active ? 'itin-day--on' : ''}`}
                      onClick={() => setDate(opt.date)}
                    >
                      <Text className="itin-day__no">{opt.dayLabel}</Text>
                      <Text className="itin-day__md">{opt.shortLabel}</Text>
                    </View>
                  );
                })}
                <Picker mode="date" value={date} onChange={(e) => setDate(String(e.detail.value))}>
                  <View className="itin-day itin-day--more">
                    <Text className="itin-day__no">其他</Text>
                    <Text className="itin-day__md">选日期</Text>
                  </View>
                </Picker>
              </View>
            </ScrollView>
          </View>

          {/* 3. 时间段：开始/结束大按钮 + 常用时段 + 快捷时长 */}
          <View className="itin-sec">
            <View className="itin-sec__head">
              <Text className="itin-sec__label">时间</Text>
              {durationText !== '' ? (
                <Text className="itin-sec__pill">约 {durationText}</Text>
              ) : endTime !== '' && endInvalid ? (
                <Text className="itin-sec__warn">结束时间需晚于开始</Text>
              ) : null}
            </View>

            <View className="itin-time-pair">
              <Picker
                mode="time"
                value={time}
                onChange={(e) => changeStartTime(String(e.detail.value))}
                style={{ flex: 1 }}
              >
                <View className="itin-time-box">
                  <Text className="itin-time-box__cap">开始</Text>
                  <Text className="itin-time-box__val">{time}</Text>
                </View>
              </Picker>

              <Text className="itin-time-arrow">→</Text>

              <Picker
                mode="time"
                value={endTime === '' ? addMinutesToClock(time, 60) : endTime}
                onChange={(e) => {
                  setEndTime(String(e.detail.value));
                  setErr('');
                }}
                style={{ flex: 1 }}
              >
                <View className={`itin-time-box ${endInvalid ? 'itin-time-box--err' : ''}`}>
                  <Text className="itin-time-box__cap">结束（选填）</Text>
                  <Text
                    className={
                      endTime === ''
                        ? 'itin-time-box__val itin-time-box__val--empty'
                        : 'itin-time-box__val'
                    }
                  >
                    {endTime === '' ? '不限' : endTime}
                  </Text>
                </View>
              </Picker>
            </View>

            <View className="itin-quick-group">
              <Text className="itin-quick-label">常用</Text>
              <View className="itin-chips">
                {TIME_PRESETS.map((p) => (
                  <Text
                    key={p.time}
                    className={`itin-chip ${time === p.time ? 'itin-chip--on' : ''}`}
                    onClick={() => changeStartTime(p.time)}
                  >
                    {p.label} {p.time}
                  </Text>
                ))}
              </View>
            </View>

            <View className="itin-quick-group">
              <Text className="itin-quick-label">时长</Text>
              <View className="itin-chips">
                {DURATION_PRESETS.map((d) => {
                  const targetEnd = addMinutesToClock(time, d.minutes);
                  const on = endTime === targetEnd;
                  return (
                    <Text
                      key={d.minutes}
                      className={`itin-chip ${on ? 'itin-chip--on' : ''}`}
                      onClick={() => {
                        setEndTime(targetEnd);
                        setErr('');
                      }}
                    >
                      +{d.label}
                    </Text>
                  );
                })}
                {endTime !== '' && (
                  <Text
                    className="itin-chip itin-chip--ghost"
                    onClick={() => {
                      setEndTime('');
                      setErr('');
                    }}
                  >
                    不设结束
                  </Text>
                )}
              </View>
            </View>
          </View>

          {/* 4. 地点 + 醒目「地图选点」 */}
          <View className="itin-sec">
            <Text className="itin-sec__label">地点（选填）</Text>
            <View className="itin-loc-row">
              <Input
                className="itin-loc-row__input"
                value={location}
                onInput={(e) => setLocation(e.detail.value)}
                placeholder="输入地点名称，或右侧地图选点"
              />
              <View className="itin-loc-row__btn" onClick={() => void pickLocation()}>
                <Icon name="map-pin" size={14} />
                <Text className="itin-loc-row__btn-text">地图选点</Text>
              </View>
            </View>
            {lat !== undefined && lng !== undefined && (
              <View className="coord-line">
                <Text className="coord-line__text">
                  已标记地图位置（{lat.toFixed(4)}, {lng.toFixed(4)}）
                </Text>
                <Text
                  className="coord-line__clear"
                  onClick={() => {
                    setLat(undefined);
                    setLng(undefined);
                  }}
                >
                  清除位置
                </Text>
              </View>
            )}
          </View>

          {/* 5. 交通方式 */}
          <View className="itin-sec">
            <Text className="itin-sec__label">交通方式（选填）</Text>
            <View className="filter-bar filter-bar--compact">
              {TRANSPORT_MODES.map((m) => (
                <Text
                  key={m}
                  className={`chip ${transport === m ? 'chip--on' : 'chip--plain'}`}
                  onClick={() => setTransport(transport === m ? '' : m)}
                >
                  <Icon name={TRANSPORT_ICON[m]} size={13} />
                  {TRANSPORT_LABEL[m]}
                </Text>
              ))}
            </View>
          </View>

          {/* 6. 简要备注 */}
          <View className="itin-sec">
            <Text className="itin-sec__label">备注（选填）</Text>
            <Input
              className="input"
              value={note}
              onInput={(e) => setNote(e.detail.value)}
              placeholder="如：带足水和防晒，提前半小时出发"
            />
          </View>

          {/* 7. 折叠区：更多图文详情（照片、重点提醒、车次/地址、参考链接） */}
          <View className="itin-more">
            <View className="itin-more__toggle" onClick={() => setMoreOpen((v) => !v)}>
              <View className="itin-more__left">
                <Text className="itin-more__title">补充更多内容</Text>
                <Text className="itin-more__sub">
                  {blocks.length > 0
                    ? `已添 ${blocks.length} 项`
                    : '照片、车次/地址、重点提醒、链接'}
                </Text>
              </View>
              <Text className="itin-more__arrow">{moreOpen ? '收起' : '展开'}</Text>
            </View>

            {moreOpen && (
              <View className="itin-more__body">
                {blocks.map((b, idx) => (
                  <View className="blk-edit" key={`bk-${idx}`}>
                    <View className="blk-edit__bar">
                      <Text className="blk-edit__kind">{BLOCK_META[b.type].label}</Text>
                      <View className="blk-edit__ops">
                        <View className="icon-btn" onClick={() => moveBlock(idx, -1)}>
                          <Text className="blk-edit__arrow">↑</Text>
                        </View>
                        <View className="icon-btn" onClick={() => moveBlock(idx, 1)}>
                          <Text className="blk-edit__arrow">↓</Text>
                        </View>
                        <View
                          className="icon-btn icon-btn--danger"
                          onClick={() => removeBlock(idx)}
                        >
                          <Icon name="close" size={13} />
                        </View>
                      </View>
                    </View>

                    {b.type === 'image' ? (
                      <View className="blk-edit__img-row">
                        <BlockThumb assetId={b.assetId} url={b.url} paths={localImages} />
                        <Input
                          className="add-row__input"
                          value={b.caption ?? ''}
                          onInput={(e) => setBlockCaption(idx, e.detail.value)}
                          placeholder={BLOCK_META.image.placeholder}
                        />
                      </View>
                    ) : (
                      <Textarea
                        className="textarea"
                        value={b.text}
                        maxlength={b.type === 'code' ? 500 : 2000}
                        autoHeight
                        onInput={(e) => setBlockText(idx, e.detail.value)}
                        placeholder={BLOCK_META[b.type].placeholder}
                      />
                    )}

                    {b.type === 'link' && (
                      <Input
                        className="input"
                        value={b.url}
                        onInput={(e) => setBlockUrl(idx, e.detail.value)}
                        placeholder="粘贴 https:// 开头的网址"
                      />
                    )}
                  </View>
                ))}

                <View className="block-adder">
                  {(
                    [
                      ['text', '文字说明'],
                      ['quote', '重点提醒'],
                      ['code', '车次/地址'],
                    ] as Array<['text' | 'quote' | 'code', string]>
                  ).map(([k, label]) => (
                    <Text key={k} className="chip chip--plain" onClick={() => addTextBlock(k)}>
                      ＋{label}
                    </Text>
                  ))}
                  <Text className="chip chip--plain" onClick={addLinkBlock}>
                    ＋参考链接
                  </Text>
                  <Text
                    className={uploading ? 'chip chip--plain chip--busy' : 'chip chip--plain'}
                    onClick={uploading ? undefined : () => void addImageBlock()}
                  >
                    {uploading ? '上传中…' : '＋添加照片'}
                  </Text>
                </View>
              </View>
            )}
          </View>
        </ScrollView>

        {/* 固定吸底操作栏 */}
        <View className="itin-sheet__foot">
          {err ? <Text className="form-error itin-sheet__err">{err}</Text> : null}
          <View className="itin-sheet__actions">
            {!item && (
              <View
                className={`btn btn--ghost itin-sheet__stage ${busy ? 'btn--busy' : ''}`}
                onClick={busy ? undefined : stageCurrent}
              >
                ＋ 再加一条
              </View>
            )}
            <View
              className={`btn itin-sheet__submit ${busy ? 'btn--busy' : ''}`}
              onClick={busy ? undefined : () => void submit()}
            >
              {busy
                ? '保存中…'
                : item
                  ? '保存修改'
                  : unsavedCount > 1
                    ? `保存全部 ${unsavedCount} 条`
                    : '保存安排'}
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}
