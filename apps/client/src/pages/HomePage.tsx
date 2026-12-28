/**
 * 总览页 —— 下一站主卡 + 月份时间轴 + 预算概览 + 心愿便签 + 最近回忆
 * ============================================================================
 * 版式对齐 2026-10-13 设计稿（截图 1/2）：
 *   页头「旅行管家AllInOne」+ 虚线徽章「2026」+ 头像圆形按钮
 *   （2026-10-16 需求：头像旁不再放加号，新建行程只保留右下角 FAB；
 *     头像渲染真实头像（可更换，见 ProfilePage），无头像时 👤 占位）
 *   ① 深绿主卡「下一站」：目的地、出发—到达虚线、N 天后出发、
 *      出发日期 / 同行 / 查看行程 三格
 *   ② 月份时间轴：全年 12 月圆点，有行程的月深绿实心、当前月描绿环
 *   ③ 预算概览：已花费总额 + 分类占比 + 查看账本
 *   ④ 心愿便签：横排票据小卡（待规划/已安排胶囊 + 投票数）
 *   ⑤ 最近回忆：最新回忆快照摘要；空态引导上传
 *   右下角橙色 FAB → 新建行程
 *
 * 数据说明：契约无「同行人数 / 总预算」字段——
 *   · 同行取家庭成员数（Family.memberCount，数据真实存在）
 *   · 预算卡只呈现已花费与分类占比（ExpenseSummary），不虚构总预算
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { Link } from '../nav/Link';
import { navigate } from '../nav';

import { api, DATA_SOURCE } from '../api/index';
import type { Trip } from '../api/types';
import { retryLogin } from '../api/session';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { ErrorBox, Loading } from '../components/Loading';
import { PageLayout } from '../components/PageLayout';
import { PhotoCover } from '../components/PhotoCover';
import { PendingRemindersCard } from '../components/ReminderPanel';
import {
  MONTH_LABELS,
  WISH_STATUS_TEXT,
  daysUntil,
  shortDate,
  tripDays,
} from '../components/shared';
import { useAsync } from '../hooks/useAsync';
import { useSession } from '../hooks/useSession';
import { useShareCard } from '../hooks/useShareCard';
import { backendOutdatedHint, isBackendOutdated } from '../utils/constants';
import { chooseTripForPhotos, pickAndUploadPhotos } from '../utils/upload';

export function HomePage() {
  // 顶层注册页面级转发（早退分支之前）—— 否则微信里右上角转发菜单是灰的
  useShareCard();

  const me = useSession();
  const [relogining, setRelogining] = useState(false);
  const [reminderRefreshKey, setReminderRefreshKey] = useState(0);

  const tripsQ = useAsync(
    useCallback(() => api.listTrips(), []),
    [],
  );

  /**
   * tab 页驻留缓存：总览页只会挂载一次，从行程详情删掉行程再切回来时不会重拉，
   * 已删行程仍留在「下一站」主卡、月份时间轴与预算卡里（issue #24）。
   * 与「行程 / 规划 / 心愿池」同口径：每次重新显示都刷新，首挂载跳过（首帧已有请求）。
   * 刷新失败时 useAsync 会置 error，页面落到 ErrorBox + 重试，不把过期列表留在屏幕上。
   */
  const shownRef = useRef(false);
  Taro.useDidShow(() => {
    if (!shownRef.current) {
      shownRef.current = true;
      return;
    }
    tripsQ.reload();
    setReminderRefreshKey((k) => k + 1);
  });

  // http 模式且未拿到登录态：bootstrap 静默登录失败，给手动重试入口。
  // 声明放在各早退分支之前——加载/错误/空态时登录卡片同样要可见
  const loginPending = DATA_SOURCE === 'http' && me === undefined;
  const sessionCard = loginPending ? (
    <View className="card" style={{ marginBottom: 12 }}>
      <Text className="muted" style={{ fontSize: 13 }}>
        微信登录未完成，数据可能加载失败
      </Text>
      <View
        className="btn btn--ghost btn--block"
        style={{ marginTop: 8, opacity: relogining ? 0.6 : 1 }}
        onClick={() => {
          setRelogining(true);
          void retryLogin().finally(() => setRelogining(false));
        }}
      >
        <Text>{relogining ? '登录中…' : '重新登录'}</Text>
      </View>
    </View>
  ) : null;

  // 首次取数（还没有数据）才整页 Loading；useDidShow 触发的静默刷新继续渲染旧内容，
  // 避免每次切回总览都闪一下 Loading、把心愿便签 / 最近回忆一起卸载重拉。
  if (tripsQ.loading && tripsQ.data === undefined)
    return (
      <>
        {sessionCard}
        <Loading />
      </>
    );
  if (tripsQ.error)
    return (
      <>
        {sessionCard}
        <ErrorBox message={tripsQ.error} onRetry={tripsQ.reload} />
      </>
    );

  const list = tripsQ.data ?? [];

  // 主行程：优先「进行中」，其次「已计划」，最后取第一条
  const primary =
    list.find((t) => t.status === 'ONGOING') ?? list.find((t) => t.status === 'PLANNED') ?? list[0];

  const year = new Date().getFullYear();

  return (
    <PageLayout
      title="旅行管家AllInOne"
      sub="你的下一站，从这里翻开"
      badge={String(year)}
      actions={
        <Link to="/profile" className="head-btn head-btn--avatar">
          <Avatar user={me} size={28} />
        </Link>
      }
    >
      {sessionCard}

      <PendingRemindersCard refreshKey={reminderRefreshKey} />

      {primary ? <NextStopCard trip={primary} /> : <NextStopEmpty />}

      <MonthRail trips={list} />

      {primary ? <BudgetCard trip={primary} /> : null}

      <WishSlips />

      <RecentMemory />

      <Link to="/trips/new" className="fab">
        <Text>＋</Text>
      </Link>
    </PageLayout>
  );
}

/* ------------------------------------------------------------------ */

/** 深绿主卡「下一站」：目的地 + 出发—到达虚线 + N 天后出发 + 三格信息 */
function NextStopCard({ trip }: { trip: Trip }) {
  const checks = useAsync(
    useCallback(() => api.listTripChecklist(trip.id), [trip.id]),
    [trip.id],
  );

  const dest = trip.destinations?.[0]?.name ?? trip.title;
  const days = daysUntil(trip.startDate);
  const spanDays = tripDays(trip);
  const allChecks = checks.data ?? [];
  const todo = allChecks.filter((c) => !c.done).length;

  return (
    <Link to={`/trips/${trip.id}`} className="hero">
      <Text className="hero__label">下一站</Text>
      <Text className="hero__title">{dest}</Text>

      <View className="hero__path">
        <View className="hero__path-dot" />
        <Text style={{ fontSize: 12, opacity: 0.85 }}>出发</Text>
        <View className="hero__path-line" />
        <Text style={{ fontSize: 12, opacity: 0.85 }}>{dest}</Text>
        <View className="hero__path-dot" />
      </View>

      <View className="hero__count">
        <Text className="hero__count-n">
          {days === null ? '—' : days <= 0 ? Math.abs(days) : days}
        </Text>
        <Text className="hero__count-cap">
          {days === null
            ? '日期待定'
            : days > 0
              ? '天后出发'
              : days === 0
                ? '今天出发'
                : '天前出发'}
        </Text>
      </View>

      <View className="hero__cells">
        <View className="hero__cell">
          <Text className="hero__cell-v">{shortDate(trip.startDate)}</Text>
          <Text className="hero__cell-cap">出发日期</Text>
        </View>
        <View className="hero__cell">
          <Text className="hero__cell-v">{spanDays > 0 ? `${spanDays} 天` : '待定'}</Text>
          <Text className="hero__cell-cap">行程天数</Text>
        </View>
        <View className="hero__go">
          <Text>查看行程</Text>
          <Icon name="chevron-right" size={15} />
        </View>
      </View>

      {allChecks.length > 0 && (
        <View style={{ marginTop: 12 }}>
          <View className="progress__bar">
            <View
              className="progress__fill"
              style={{
                width: `${Math.round(((allChecks.length - todo) / allChecks.length) * 100)}%`,
              }}
            />
          </View>
          <View className="progress__label">
            <Text>
              行前准备 {allChecks.length - todo}/{allChecks.length}
            </Text>
            <Text>{todo > 0 ? `待办 ${todo} 项` : '已就绪'}</Text>
          </View>
        </View>
      )}
    </Link>
  );
}

/** 无行程时的深绿引导卡（同主卡外观，保持版面不断裂） */
function NextStopEmpty() {
  return (
    <View className="hero">
      <Text className="hero__label">下一站</Text>
      <Text className="hero__title">还没有安排</Text>
      <Text className="hero__empty-cap">
        点右下角的加号，把你的第一个行程排上日程。想去的地方，从这张卡开始。
      </Text>
      <View style={{ marginTop: 14 }}>
        <Link to="/trips/new" className="head-btn head-btn--accent">
          <Icon name="plus" size={16} />
        </Link>
      </View>
    </View>
  );
}

/** 月份时间轴：全年 12 月，有行程实心、当前月描环 */
function MonthRail({ trips }: { trips: Trip[] }) {
  const nowMonth = new Date().getMonth() + 1;
  const onMonths = useMemo(() => {
    const set = new Set<number>();
    for (const t of trips) {
      if (t.startDate) set.add(Number(t.startDate.slice(5, 7)));
    }
    return set;
  }, [trips]);

  return (
    <View className="month-rail">
      {MONTH_LABELS.map((label, i) => {
        const m = i + 1;
        const on = onMonths.has(m);
        const now = m === nowMonth;
        return (
          <View className="month-rail__item" key={label}>
            <View
              className={`month-rail__dot${now ? ' month-rail__dot--now' : on ? ' month-rail__dot--on' : ''}`}
            />
            <Text className={`month-rail__label${on || now ? ' month-rail__label--on' : ''}`}>
              {label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** 预算概览：已花费总额 + 分类占比（契约无「总预算」字段，不虚构分母） */
function BudgetCard({ trip }: { trip: Trip }) {
  const q = useAsync(
    useCallback(() => api.expenseSummary(trip.id), [trip.id]),
    [trip.id],
  );

  if (q.loading || q.error || !q.data) return null;
  const s = q.data;
  const cats = s.byCategory.slice(0, 3);
  const max = Math.max(1, ...cats.map((c) => Number(c.amountCny)));
  const count = cats.length;

  return (
    <>
      <View className="section-title">
        <Text className="section-title__icon">
          <Icon name="wallet" size={16} />
        </Text>
        预算概览
        <Text className="section-title__side">{trip.title}</Text>
      </View>
      <View className="card">
        <View className="budget__row">
          <Text className="budget__cap">
            <Icon name="wallet" size={15} /> 已花费 / 总预算
          </Text>
          <Text className="budget__num">
            ¥{fmtMoney(s.totalCny)}
            <Text className="budget__den">/ 待定</Text>
          </Text>
        </View>
        <View className="progress" style={{ marginTop: 10 }}>
          <View className="progress__bar">
            <View className="progress__fill" style={{ width: '100%' }} />
          </View>
        </View>
        {cats.length > 0 && (
          <View className="bars" style={{ marginTop: 12 }}>
            {cats.map((c) => (
              <View className="bar__row" key={c.category}>
                <Text className="bar__name">{c.category}</Text>
                <View className="bar__track">
                  <View
                    className="bar__fill"
                    style={{ width: `${Math.round((Number(c.amountCny) / max) * 100)}%` }}
                  />
                </View>
                <Text className="bar__val">¥{fmtMoney(c.amountCny)}</Text>
              </View>
            ))}
          </View>
        )}
        <View className="budget__foot">
          <Text>{count > 0 ? `共 ${cats.length} 类已记账` : '还没有记账'}</Text>
          <Link to={`/trips/${trip.id}?tab=expense`} className="budget__link">
            查看账本
            <Icon name="chevron-right" size={13} />
          </Link>
        </View>
      </View>
    </>
  );
}

/** 心愿便签：横排票据小卡，点击前往心愿清单 */
function WishSlips() {
  const q = useAsync(
    useCallback(() => api.listWishes(), []),
    [],
  );

  if (q.loading || q.error) return null;
  const open = (q.data ?? []).filter((w) => w.status !== 'ARCHIVED').slice(0, 4);

  return (
    <>
      <View className="section-title">
        心愿便签
        <Text className="section-title__side" style={{ marginLeft: 8 }}>
          想去的地方
        </Text>
        <Link to="/wishes" className="section-title__side" style={{ marginLeft: 'auto' }}>
          全部心愿
          <Icon name="chevron-right" size={13} />
        </Link>
      </View>
      {open.length === 0 ? (
        <View className="card">
          <Text className="muted">还没有心愿，去心愿清单添加一个吧</Text>
        </View>
      ) : (
        <View className="slip-rail">
          {open.map((w) => (
            <View className="note-slip" key={w.id} onClick={() => navigate('/wishes')}>
              <Text className="note-slip__title">{w.title}</Text>
              <View className="note-slip__row">
                <Text className={`note-slip__st note-slip__st--${w.status.toLowerCase()}`}>
                  {WISH_STATUS_TEXT[w.status]}
                </Text>
              </View>
              {w.note ? (
                <Text className="note-slip__meta" style={{ lineHeight: 1.5 }}>
                  {w.note}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      )}
    </>
  );
}

/** 最近回忆：按行程/月份自动聚合的照片回忆组横向卡片 */
function RecentMemory() {
  const q = useAsync(
    useCallback(() => api.listPhotoMemories({ limit: 8 }), []),
    [],
  );
  const [busy, setBusy] = useState(false);

  const groups = q.data ?? [];

  const upload = async () => {
    const tripId = await chooseTripForPhotos();
    if (tripId === null) return;
    setBusy(true);
    try {
      await pickAndUploadPhotos(tripId);
      q.reload();
    } catch {
      /* 用户取消或失败：静默 */
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <View className="section-title">
        <Text className="section-title__icon">
          <Icon name="camera" size={16} />
        </Text>
        最近回忆
        <Link to="/memory" className="section-title__side" style={{ marginLeft: 'auto' }}>
          回忆墙
          <Icon name="chevron-right" size={13} />
        </Link>
      </View>

      {isBackendOutdated(q.error) ? (
        <View className="card">
          <Text style={{ fontSize: 12.5, fontWeight: 600 }}>最近回忆暂不可用</Text>
          <Text className="muted" style={{ fontSize: 11.5, lineHeight: 1.7, marginTop: 4 }}>
            {backendOutdatedHint('缺少 /media/memories 接口')}。照片本身没丢，
            进「回忆墙」或行程的「照片」tab 仍能查看。
          </Text>
        </View>
      ) : groups.length === 0 ? (
        <View className="card">
          <View className="blank" style={{ padding: '26px 12px 6px' }}>
            <View className="blank__art" style={{ width: 92, height: 92, fontSize: 44 }}>
              🖼️
            </View>
            <Text className="blank__title" style={{ fontSize: 14.5 }}>
              回忆墙还空着
            </Text>
            <Text className="blank__cap">在行程里传几张照片，这里会自动长出回忆</Text>
            <View
              className={`btn btn--accent ${busy ? 'btn--busy' : ''}`}
              style={{ marginTop: 6, padding: '0 18px' }}
              onClick={busy ? undefined : () => void upload()}
            >
              <Icon name="camera" size={14} />
              <Text style={{ color: '#fff' }}>{busy ? '上传中…' : '上传照片'}</Text>
            </View>
          </View>
        </View>
      ) : (
        <ScrollView scrollX className="memo-strip" enhanced showScrollbar={false}>
          <View className="memo-strip__track">
            {groups.map((g) => (
              <View
                key={`${g.kind}-${g.tripId ?? g.month ?? ''}`}
                className="memo-card"
                onClick={() =>
                  navigate(
                    g.kind === 'TRIP' && g.tripId !== null
                      ? `/trips/${g.tripId}?tab=photo&readonly=1`
                      : '/memory',
                  )
                }
              >
                <PhotoCover url={g.cover} />
                <View className="memo-card__veil" />
                <View className="memo-card__meta">
                  <Text className="memo-card__title">{g.title}</Text>
                  <Text className="memo-card__sub">
                    {[g.subtitle, `${g.photoCount} 张`].filter((s) => s !== '').join(' · ')}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        </ScrollView>
      )}
    </>
  );
}

/** 金额格式化：2160 → 2,160.00 去掉无谓小数（.00 时取整） */
function fmtMoney(s: string): string {
  const n = Number(s);
  if (Number.isNaN(n)) return s;
  return Number.isInteger(n)
    ? n.toLocaleString('zh-CN')
    : n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default HomePage;
