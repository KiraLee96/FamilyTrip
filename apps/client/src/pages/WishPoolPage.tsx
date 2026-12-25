/**
 * 心愿池 —— 全家提想法 → 投票 → 票高的转成行程（Taro 同构版）
 * ============================================================================
 * 交互核心：
 *   1. 全家提心愿 & 编辑心愿（标题、补充说明、出游标签）
 *   2. 点右侧票数按钮投票/取消，本地立即反馈
 *   3. 状态温和流转（待投票 → 已成行 / 已实现 / 暂不去），不提供物理删除，
 *      「暂不去」的心愿可随时在筛选栏或底部归档区「重新放回心愿池」
 */

import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react';
import { Input, Picker, Text, Textarea, View } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';

import { api } from '../api/index';
import { ensureFamily } from '../api/family';
import type { Wish } from '../api/types';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, Loading } from '../components/Loading';
import { PageLayout } from '../components/PageLayout';
import { NoFamilyHint, SectionTitle } from '../components/shared';
import { useAsync } from '../hooks/useAsync';
import { useShareCard } from '../hooks/useShareCard';
import { navigate } from '../nav';
import { PRESET_WISH_TAGS, normalizeWishTags } from '../utils/wishTags';

const WISH_POOL_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'open', label: '待投票' },
  { key: 'adopted', label: '已成行' },
  { key: 'done', label: '已实现' },
  { key: 'archived', label: '暂不去' },
] as const;

type WishPoolFilter = (typeof WISH_POOL_FILTERS)[number]['key'];

const MAX_WISH_TAGS = 5;

export function WishPoolPage(): ReactElement {
  // 顶层注册页面级转发（早退分支之前）—— 否则微信里右上角转发菜单是灰的
  useShareCard();

  const [familyId, setFamilyId] = useState<string | undefined>(undefined);
  const q = useAsync(
    useCallback(() => api.listWishes(familyId), [familyId]),
    [familyId],
  );
  const [local, setLocal] = useState<Record<string, Wish>>({});
  const [filter, setFilter] = useState<WishPoolFilter>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [busyWishId, setBusyWishId] = useState<string>('');

  // 初始化家庭 id（Mock 下只有一个家庭）
  const families = useAsync(
    useCallback(() => api.listFamilies(), []),
    [],
  );

  // 获取行程列表供提心愿抽屉选择关联 & 映射已关联行程标题
  const tripsQ = useAsync(
    useCallback(() => api.listTrips(), []),
    [],
  );

  // 每次回到心愿池页重新拉取（例如在行程页删除行程后返回，同步心愿状态与关联标签）
  const mountedRef = useRef(false);
  useDidShow(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    setLocal({});
    q.reload();
    tripsQ.reload();
  });

  const tripTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tripsQ.data ?? []) {
      map.set(t.id, t.title);
    }
    return map;
  }, [tripsQ.data]);

  // ─── 提心愿 / 编辑心愿 复用抽屉的状态 ───
  const [wishOpen, setWishOpen] = useState(false);
  const [editingWish, setEditingWish] = useState<Wish | null>(null);
  const [wishTitle, setWishTitle] = useState('');
  const [wishNote, setWishNote] = useState('');
  const [wishTags, setWishTags] = useState<string[]>([]);
  const [customTag, setCustomTag] = useState('');
  const [wishTripId, setWishTripId] = useState<string>('');
  const [wishBusy, setWishBusy] = useState(false);
  const [wishErr, setWishErr] = useState('');

  const tripOptions = useMemo(() => {
    const list = tripsQ.data ?? [];
    return [
      { label: '不关联行程', value: '' },
      ...list.map((t) => ({ label: t.title, value: t.id })),
    ];
  }, [tripsQ.data]);

  // 标签选项：常用预设标签 + 当前编辑心愿上已有的自定义标签
  const selectableTags = useMemo(
    () => normalizeWishTags([...PRESET_WISH_TAGS, ...wishTags]),
    [wishTags],
  );

  const onVote = useCallback(async (wish: Wish) => {
    if (wish.status === 'ARCHIVED') {
      void Taro.showToast({ title: '放回心愿池后就能继续投票啦', icon: 'none' });
      return;
    }
    try {
      const r = await api.voteWish(wish.id);
      setLocal((m) => {
        const base = m[wish.id] ?? wish;
        return { ...m, [wish.id]: { ...base, votes: r.votes, votedByMe: r.votedByMe } };
      });
    } catch (e: unknown) {
      void Taro.showToast({ title: e instanceof Error ? e.message : '投票失败', icon: 'none' });
    }
  }, []);

  const resetWishForm = (): void => {
    setEditingWish(null);
    setWishTitle('');
    setWishNote('');
    setWishTags([]);
    setCustomTag('');
    setWishTripId('');
    setWishErr('');
  };

  const openCreateWish = (): void => {
    resetWishForm();
    setWishOpen(true);
  };

  const openEditWish = (wish: Wish): void => {
    setEditingWish(wish);
    setWishTitle(wish.title);
    setWishNote(wish.note ?? '');
    setWishTags(wish.tags ?? []);
    setCustomTag('');
    setWishTripId('');
    setWishErr('');
    setWishOpen(true);
  };

  const toggleWishTag = (tag: string): void => {
    setWishErr('');
    setWishTags((prev) => {
      if (prev.includes(tag)) return prev.filter((t) => t !== tag);
      if (prev.length >= MAX_WISH_TAGS) {
        setWishErr(`最多选 ${MAX_WISH_TAGS} 个标签就够用啦`);
        return prev;
      }
      return [...prev, tag];
    });
  };

  const addCustomTag = (): void => {
    const clean = customTag.trim();
    if (clean === '') return;
    if (clean.length > 12) {
      setWishErr('单个标签别超过 12 个字');
      return;
    }
    if (wishTags.includes(clean)) {
      setCustomTag('');
      return;
    }
    if (wishTags.length >= MAX_WISH_TAGS) {
      setWishErr(`最多选 ${MAX_WISH_TAGS} 个标签就够用啦`);
      return;
    }
    setWishErr('');
    setWishTags((prev) => [...prev, clean]);
    setCustomTag('');
  };

  const submitWish = async (): Promise<void> => {
    const name = wishTitle.trim();
    if (name === '') {
      setWishErr('先写一句心愿吧，比如「带孩子赶海捡贝壳」');
      return;
    }
    setWishBusy(true);
    setWishErr('');
    try {
      const cleanTags = normalizeWishTags(wishTags);
      const cleanNote = wishNote.trim();

      if (editingWish !== null) {
        const updated = await api.updateWish(editingWish.id, {
          title: name,
          note: cleanNote,
          tags: cleanTags,
        });
        setLocal((m) => ({ ...m, [editingWish.id]: updated }));
        setWishOpen(false);
        resetWishForm();
        q.reload();
        void Taro.showToast({ title: '已保存修改', icon: 'success' });
        return;
      }

      // 家庭可选：没有家庭时先自动建一个「我的家庭」
      let target: string;
      const known = familyId ?? families.data?.[0]?.id;
      if (known !== undefined) {
        target = known;
      } else {
        try {
          target = (await ensureFamily(api)).id;
          families.reload();
        } catch (e) {
          setWishErr(e instanceof Error ? e.message : '暂时无法创建家庭，请稍后重试');
          return;
        }
      }
      await api.createWish({
        familyId: target,
        title: name,
        ...(cleanNote !== '' ? { description: cleanNote } : {}),
        ...(cleanTags.length > 0 ? { tags: cleanTags } : {}),
        ...(wishTripId ? { tripId: wishTripId } : {}),
      });
      setWishOpen(false);
      resetWishForm();
      if (familyId === undefined) setFamilyId(target);
      else q.reload();
      void Taro.showToast({ title: '已放进心愿池', icon: 'success' });
    } catch (e: unknown) {
      setWishErr(e instanceof Error ? e.message : '提交失败，请重试');
    } finally {
      setWishBusy(false);
    }
  };

  const onChangeStatus = async (
    wish: Wish,
    nextStatus: Wish['status'],
    toastTitle: string,
  ): Promise<void> => {
    if (busyWishId !== '') return;
    setBusyWishId(wish.id);
    try {
      const updated = await api.updateWish(wish.id, { status: nextStatus });
      setLocal((m) => ({ ...m, [wish.id]: updated }));
      q.reload();
      void Taro.showToast({ title: toastTitle, icon: 'success' });
    } catch (e: unknown) {
      void Taro.showToast({
        title: e instanceof Error ? e.message : '操作失败，请重试',
        icon: 'none',
      });
    } finally {
      setBusyWishId('');
    }
  };

  const onPromoteToTrip = async (wish: Wish): Promise<void> => {
    const target = wish.familyId || familyId || families.data?.[0]?.id;
    if (!target) {
      void Taro.showToast({ title: '无法获取家庭信息', icon: 'none' });
      return;
    }
    try {
      const res = await api.toTripDraft({
        familyId: target,
        wishIds: [wish.id],
        title: `${wish.title} 之旅`,
      });
      void Taro.showToast({ title: '已转为行程草稿', icon: 'success' });
      navigate(`/trips/${res.trip.id}`);
    } catch (e: unknown) {
      void Taro.showToast({
        title: e instanceof Error ? e.message : '转行程失败',
        icon: 'none',
      });
    }
  };

  if (q.loading || families.loading) return <Loading />;
  if (q.error) return <ErrorBox message={q.error} onRetry={q.reload} />;

  const list = (q.data ?? []).map((w) => local[w.id] ?? w);
  const open = list.filter((w) => w.status === 'OPEN').sort((a, b) => b.votes - a.votes);
  const adopted = list.filter((w) => w.status === 'ADOPTED');
  const done = list.filter((w) => w.status === 'DONE');
  const archived = list.filter((w) => w.status === 'ARCHIVED');
  const activeCount = open.length + adopted.length + done.length;
  const topWish = open[0];

  const renderWishList = (items: Wish[]): ReactElement => (
    <View className="card card--flush">
      {items.map((w) => (
        <WishRow
          key={w.id}
          wish={w}
          busy={busyWishId === w.id}
          tripTitleMap={tripTitleMap}
          onVote={(x) => void onVote(x)}
          onPromote={(x) => void onPromoteToTrip(x)}
          onEdit={openEditWish}
          onMarkDone={(x) => void onChangeStatus(x, 'DONE', '已标为实现')}
          onArchive={(x) => void onChangeStatus(x, 'ARCHIVED', '已放到暂不去')}
          onRestore={(x) => void onChangeStatus(x, 'OPEN', '已放回心愿池')}
        />
      ))}
    </View>
  );

  return (
    <PageLayout title="心愿池" sub="全家投票，票高的先安排">
      {(families.data ?? []).length === 0 ? <NoFamilyHint /> : null}
      <View className="card row-between">
        <View>
          <Text style={{ fontSize: 13.5, fontWeight: 600 }}>
            {families.data?.[0]?.name ?? '我的家庭'}
          </Text>
          <Text className="muted" style={{ marginTop: 2 }}>
            共 {activeCount} 条心愿 · 待投票 {open.length} 条 · 已实现 {done.length} 条
          </Text>
        </View>
        <View className="btn" onClick={openCreateWish}>
          <Icon name="plus" size={15} />
          提心愿
        </View>
      </View>

      <View className="seg">
        {WISH_POOL_FILTERS.map((f) => {
          const countSuffix =
            f.key === 'archived' && archived.length > 0 ? ` (${archived.length})` : '';
          return (
            <Text
              key={f.key}
              className={filter === f.key ? 'seg__btn seg__btn--on' : 'seg__btn'}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
              {countSuffix}
            </Text>
          );
        })}
      </View>

      {filter === 'all' && (
        <>
          {adopted.length > 0 && (
            <>
              <SectionTitle icon="route">已成行</SectionTitle>
              {renderWishList(adopted)}
            </>
          )}

          <SectionTitle icon="heart">待投票（按热度）</SectionTitle>
          {open.length === 0 ? <Empty text="还没有待投票的心愿" /> : renderWishList(open)}

          {done.length > 0 && (
            <>
              <SectionTitle icon="check">已实现</SectionTitle>
              {renderWishList(done)}
            </>
          )}

          {topWish ? (
            <View style={{ display: 'flex', justifyContent: 'center', marginTop: 14 }}>
              <View
                className="btn btn--ghost"
                style={{ fontSize: 13, padding: '6px 14px', borderRadius: 16 }}
                onClick={() => void onPromoteToTrip(topWish)}
              >
                <Icon name="route" size={14} />
                <Text style={{ marginLeft: 4 }}>
                  将票数最高（{topWish.title}）直接转为行程草稿 ›
                </Text>
              </View>
            </View>
          ) : (
            <Text className="muted" style={{ textAlign: 'center', marginTop: 14 }}>
              票数最高的一条，可以直接转成行程草稿
            </Text>
          )}

          {archived.length > 0 && (
            <>
              <View className="wish-archive-toggle" onClick={() => setShowArchived((v) => !v)}>
                <Text>
                  {showArchived
                    ? `收起暂不去的心愿（${archived.length}）`
                    : `查看暂不去的心愿（${archived.length}）›`}
                </Text>
              </View>
              {showArchived && renderWishList(archived)}
            </>
          )}
        </>
      )}

      {filter === 'open' && (
        <>
          <SectionTitle icon="heart">待投票（按热度）</SectionTitle>
          {open.length === 0 ? <Empty text="还没有待投票的心愿" /> : renderWishList(open)}
        </>
      )}

      {filter === 'adopted' && (
        <>
          <SectionTitle icon="route">已成行</SectionTitle>
          {adopted.length === 0 ? <Empty text="还没有关联行程的心愿" /> : renderWishList(adopted)}
        </>
      )}

      {filter === 'done' && (
        <>
          <SectionTitle icon="check">已实现</SectionTitle>
          {done.length === 0 ? <Empty text="还没有标为已实现的心愿" /> : renderWishList(done)}
        </>
      )}

      {filter === 'archived' && (
        <>
          <SectionTitle icon="circle">暂不去 / 已归档</SectionTitle>
          {archived.length === 0 ? (
            <Empty text="这里还没有暂不去的心愿" />
          ) : (
            renderWishList(archived)
          )}
        </>
      )}

      {wishOpen && (
        <View className="sheet-root">
          <View className="sheet-mask" onClick={() => setWishOpen(false)} />
          <View className="sheet">
            <View className="sheet__head">
              <Text className="sheet__title">
                {editingWish !== null ? '编辑心愿' : '提一个心愿'}
              </Text>
              <View className="sheet__close" onClick={() => setWishOpen(false)}>
                <Icon name="close" size={15} />
              </View>
            </View>

            <View className="field">
              <Text className="field__label">心愿</Text>
              <Input
                className="input"
                value={wishTitle}
                maxlength={128}
                placeholder="比如：带孩子赶海捡贝壳"
                onInput={(e) => setWishTitle(e.detail.value)}
              />
            </View>

            <View className="field">
              <Text className="field__label">补充说明（选填）</Text>
              <Textarea
                className="textarea"
                value={wishNote}
                maxlength={500}
                placeholder="想什么时候去、有什么讲究，都可以写在这里"
                onInput={(e) => setWishNote(e.detail.value)}
              />
            </View>

            <View className="field">
              <Text className="field__label">标签（选填，最多 {MAX_WISH_TAGS} 个）</Text>
              <View className="wish-tag-grid">
                {selectableTags.map((tag) => {
                  const selected = wishTags.includes(tag);
                  return (
                    <Text
                      key={tag}
                      className={selected ? 'wish-tag-chip wish-tag-chip--on' : 'wish-tag-chip'}
                      onClick={() => toggleWishTag(tag)}
                    >
                      {tag}
                    </Text>
                  );
                })}
              </View>
              <View className="wish-tag-custom">
                <Input
                  className="input wish-tag-custom__input"
                  value={customTag}
                  maxlength={12}
                  placeholder="也可以自己写一个标签"
                  onInput={(e) => setCustomTag(e.detail.value)}
                  onConfirm={addCustomTag}
                />
                <View className="btn btn--ghost" onClick={addCustomTag}>
                  添加
                </View>
              </View>
            </View>

            {editingWish === null && (
              <View className="field">
                <Text className="field__label">关联行程（选填）</Text>
                <Picker
                  mode="selector"
                  range={tripOptions.map((o) => o.label)}
                  value={Math.max(
                    0,
                    tripOptions.findIndex((o) => o.value === wishTripId),
                  )}
                  onChange={(e) => {
                    const idx = Number(e.detail.value);
                    setWishTripId(tripOptions[idx]?.value ?? '');
                  }}
                >
                  <View className="input row-between" style={{ alignItems: 'center' }}>
                    <Text>
                      {tripOptions.find((o) => o.value === wishTripId)?.label ?? '不关联行程'}
                    </Text>
                    <Icon name="chevron-right" size={14} />
                  </View>
                </Picker>
              </View>
            )}

            {wishErr ? <Text className="form-error">{wishErr}</Text> : null}

            <View className="sheet__ops">
              <View className="btn btn--ghost sheet__op" onClick={() => setWishOpen(false)}>
                取消
              </View>
              <View
                className={`btn sheet__op ${wishBusy ? 'btn--busy' : ''}`}
                onClick={wishBusy ? undefined : () => void submitWish()}
              >
                {editingWish !== null
                  ? wishBusy
                    ? '保存中…'
                    : '保存修改'
                  : wishBusy
                    ? '提交中…'
                    : '放进心愿池'}
              </View>
            </View>
          </View>
        </View>
      )}
    </PageLayout>
  );
}

function WishRow({
  wish,
  busy,
  tripTitleMap,
  onVote,
  onPromote,
  onEdit,
  onMarkDone,
  onArchive,
  onRestore,
}: {
  wish: Wish;
  busy: boolean;
  tripTitleMap: Map<string, string>;
  onVote: (wish: Wish) => void;
  onPromote: (wish: Wish) => void;
  onEdit: (wish: Wish) => void;
  onMarkDone: (wish: Wish) => void;
  onArchive: (wish: Wish) => void;
  onRestore: (wish: Wish) => void;
}): ReactElement {
  // 仅渲染在当前有效行程列表里存在的关联（已删行程不显示）
  const linkedTrips = (wish.tripIds ?? [])
    .map((tid) => ({ id: tid, title: tripTitleMap.get(tid) }))
    .filter((item): item is { id: string; title: string } => item.title !== undefined);

  const opBusyClass = busy ? ' wish__op--busy' : '';

  return (
    <View className="wish">
      <View className="wish__body">
        <View className="wish__title">
          <Text>{wish.title}</Text>
          {wish.status === 'ADOPTED' && (
            <Text className="tag" style={{ background: '#e5f7ef', color: '#16794f' }}>
              已成行
            </Text>
          )}
          {wish.status === 'DONE' && (
            <Text className="tag" style={{ background: '#e5f7ef', color: '#16794f' }}>
              已实现
            </Text>
          )}
          {wish.status === 'ARCHIVED' && <Text className="tag">暂不去</Text>}
        </View>
        {linkedTrips.length > 0 && (
          <View
            style={{
              display: 'flex',
              flexDirection: 'row',
              flexWrap: 'wrap',
              gap: 6,
              marginTop: 4,
            }}
          >
            {linkedTrips.map((lt) => (
              <Text
                key={lt.id}
                className="tag"
                style={{ background: '#e8f0fe', color: '#1967d2', cursor: 'pointer' }}
                onClick={() => navigate(`/trips/${lt.id}`)}
              >
                {lt.title} ›
              </Text>
            ))}
          </View>
        )}
        {wish.note && <Text className="wish__note">{wish.note}</Text>}
        {(wish.tags ?? []).length > 0 && (
          <View className="wish__tags">
            {(wish.tags ?? []).map((t) => (
              <Text key={t} className="tag">
                {t}
              </Text>
            ))}
          </View>
        )}
        <View className="wish__ops">
          {(wish.status === 'OPEN' || wish.status === 'ADOPTED') && (
            <Text
              className={`wish__op wish__op--primary${opBusyClass}`}
              onClick={busy ? undefined : () => onPromote(wish)}
            >
              {wish.status === 'ADOPTED' ? '再安排行程 ›' : '去安排行程 ›'}
            </Text>
          )}
          <Text
            className={`wish__op${opBusyClass}`}
            onClick={busy ? undefined : () => onEdit(wish)}
          >
            编辑
          </Text>
          {(wish.status === 'OPEN' || wish.status === 'ADOPTED') && (
            <Text
              className={`wish__op wish__op--done${opBusyClass}`}
              onClick={busy ? undefined : () => onMarkDone(wish)}
            >
              标为已实现
            </Text>
          )}
          {wish.status === 'DONE' && (
            <Text
              className={`wish__op wish__op--primary${opBusyClass}`}
              onClick={busy ? undefined : () => onRestore(wish)}
            >
              放回心愿池
            </Text>
          )}
          {wish.status !== 'ARCHIVED' ? (
            <Text
              className={`wish__op wish__op--muted${opBusyClass}`}
              onClick={busy ? undefined : () => onArchive(wish)}
            >
              暂不去
            </Text>
          ) : (
            <Text
              className={`wish__op wish__op--primary${opBusyClass}`}
              onClick={busy ? undefined : () => onRestore(wish)}
            >
              重新放回心愿池
            </Text>
          )}
        </View>
      </View>
      <View
        className={wish.votedByMe && wish.status !== 'ARCHIVED' ? 'vote vote--on' : 'vote'}
        style={wish.status === 'ARCHIVED' ? { opacity: 0.55 } : undefined}
        onClick={() => onVote(wish)}
      >
        <Icon name="heart" size={17} />
        <Text className="vote__n">{wish.votes}</Text>
        <Text className="vote__cap">
          {wish.status === 'ARCHIVED' ? '已归档' : wish.votedByMe ? '已投' : '投票'}
        </Text>
      </View>
    </View>
  );
}

export default WishPoolPage;
