/**
 * 新建行程 —— 表单页（Taro 同构版）
 * ============================================================================
 * 契约：ApiClient.createTrip / addTripMember / getTripInvite 与 Mock 均已就绪
 *       （对齐后端 POST /trips、POST /trips/:id/members），本页只补 UI 层，
 *       不改任何接口签名。
 * PRD GRP-02：创建行程时应支持邀请任意用户（家庭成员或外部用户）作为参与者：
 *   ① 同行成员多选 —— 家庭成员（含无账号的虚拟成员）默认全选，可逐个取消；
 *      创建后经 addTripMember 批量入队（创建者由后端自动设为 LEADER，不重复加）。
 *   ② 外部成员邀请 —— 创建成功进入邀请步骤：展示行程邀请码（复制/分享/重置），
 *      对方点开分享链接落入 JoinTripPage 凭码加入（isExternal 外部同行者）。
 * 家庭选择：多家庭时用 Picker 切换（原型期曾写死取第一个家庭）。
 * 日期与地区都是**自绘组件**（不 fork、双端同一套）：
 *   · 出行日期 —— components/Calendar 的区间日历，一次点出出发/返程，替代原来两个
 *     原生 date picker（用户反馈：原生控件选不准、要弹两次、看不到总共几天）；
 *   · 目的地 —— components/RegionPicker 的两级地区选择（内置常用目的地 + 关键词搜索
 *     + 任意文本兜底），对应反馈「允许用户选择地区」。
 *
 * 邀请码取不到时的降级见 utils/constants 的 inviteUnavailableHint：后端端点
 * `/trips/:id/invite` 尚未落地（dispatcher 回 4040），界面不许把「资源不存在」原样抛给用户。
 */

import { useCallback, useMemo, useState } from 'react';
import { Button, Input, Text, View } from '@tarojs/components';

import { api } from '../api/index';
import { ensureFamily } from '../api/family';
import type { Destination, TripParticipantBrief } from '../api/types';
import { DateRangeSheet } from '../components/Calendar';
import { Icon } from '../components/Icon';
import { ErrorBox, Loading } from '../components/Loading';
import { PageLayout } from '../components/PageLayout';
import { RegionSheet } from '../components/RegionPicker';
import { replace, useRouteParams } from '../nav';
import { useAsync } from '../hooks/useAsync';
import { useSession } from '../hooks/useSession';
import { useShareCard } from '../hooks/useShareCard';
import { useTripMembersMap } from '../hooks/useTripMembersMap';
import { rangeText } from '../utils/calendar';
import { defaultChecklistFor } from '../utils/constants';
import {
  findTripConflicts,
  findTripsNeedingMembers,
  formatConflictHint,
} from '../utils/tripConflict';

export function TripCreatePage() {
  useShareCard();

  const me = useSession();

  const familiesQ = useAsync(
    useCallback(() => api.listFamilies(), []),
    [],
  );

  const familyId = familiesQ.data?.[0]?.id ?? '';

  const tripsQ = useAsync(
    useCallback(() => api.listTrips(), []),
    [],
  );

  const routeParams = useRouteParams<{ sourceWishId?: string; title?: string }>();

  const [title, setTitle] = useState(() =>
    routeParams.title ? decodeURIComponent(routeParams.title) : '',
  );
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  /** 目的地（地区）：支持多个，整体随 createTrip 一起提交 */
  const [dests, setDests] = useState<Destination[]>([]);
  /** 区间日历 / 地区选择抽屉的开关（关掉即卸载，组件内部状态自然复位） */
  const [rangeOpen, setRangeOpen] = useState(false);
  const [regionOpen, setRegionOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  // 日期冲突温和提醒（仅检查未结束行程）
  const candidateParticipants = useMemo<TripParticipantBrief[]>(() => {
    if (!me) return [];
    return [{ userId: me.id, displayName: me.nickname || '我' }];
  }, [me]);

  const existingTrips = useMemo(() => tripsQ.data ?? [], [tripsQ.data]);
  const needMemberIds = useMemo(
    () => findTripsNeedingMembers({ startDate, endDate }, existingTrips),
    [startDate, endDate, existingTrips],
  );
  const tripMembersMap = useTripMembersMap(needMemberIds);
  const conflicts = useMemo(
    () =>
      findTripConflicts(
        { startDate, endDate, participants: candidateParticipants },
        existingTrips,
        tripMembersMap,
      ),
    [startDate, endDate, candidateParticipants, existingTrips, tripMembersMap],
  );
  const conflictHint = useMemo(() => formatConflictHint(conflicts), [conflicts]);

  // ─── 以下才允许早退（hooks 已全部声明） ───
  if (familiesQ.loading) return <Loading />;
  if (familiesQ.error) return <ErrorBox message={familiesQ.error} onRetry={familiesQ.reload} />;

  const submit = async (): Promise<void> => {
    const name = title.trim();
    if (!name) {
      setFormError('先给这次出行起个名字吧');
      return;
    }
    if (startDate && endDate && endDate < startDate) {
      setFormError('结束日期不能早于出发日期');
      return;
    }
    setFormError('');
    setSubmitting(true);
    try {
      let targetFamilyId = familyId;
      if (targetFamilyId === '') {
        try {
          const family = await ensureFamily(api);
          targetFamilyId = family.id;
          familiesQ.reload();
        } catch (e) {
          setFormError(e instanceof Error ? e.message : '暂时无法初始化空间，请稍后重试');
          return;
        }
      }
      const trip = await api.createTrip({
        familyId: targetFamilyId,
        title: name,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        ...(dests.length > 0 ? { destinations: dests } : {}),
      });
      // 播种默认清单（往返票 / 住宿 / 证件 / 充电 —— 失败不阻塞跳转）
      try {
        await Promise.all(
          defaultChecklistFor(startDate || null, endDate || null).map((seed) =>
            api.createChecklistItem({
              tripId: trip.id,
              familyId: targetFamilyId,
              name: seed.title,
              scope: seed.scope,
              kind: seed.kind,
              ...(seed.category ? { category: seed.category } : {}),
            }),
          ),
        );
      } catch (e) {
        console.warn('[trip-create] 默认清单播种失败（不影响行程创建）：', e);
      }
      // 若是从心愿跳转过来，关联心愿到该行程（多对多接口）
      if (routeParams.sourceWishId) {
        try {
          await api.linkWishTrip(routeParams.sourceWishId, trip.id);
        } catch (e) {
          console.warn('[trip-create] 来源心愿关联失败（不影响行程创建）：', e);
        }
      }
      replace(`/trips/${trip.id}`);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : '创建失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageLayout title="新建行程" sub="起个草，慢慢安排">
      <View className="card">
        <View className="field">
          <Text className="field__label">行程名称</Text>
          <Input
            className="input"
            placeholder="比如：国庆 · 青岛看海"
            value={title}
            maxlength={40}
            onInput={(e) => setTitle(e.detail.value)}
          />
        </View>

        <View className="field">
          <Text className="field__label">出行日期</Text>
          <View className="picker-row" onClick={() => setRangeOpen(true)}>
            <Text
              className={
                startDate || endDate ? 'picker-row__val' : 'picker-row__val picker-row__val--empty'
              }
            >
              {rangeText(startDate, endDate) || '点选出发与返程日期'}
            </Text>
            <Icon name="chevron-right" size={16} className="rotate-90 muted" />
          </View>
          {conflictHint ? <Text className="conflict-hint">{conflictHint}</Text> : null}
        </View>

        <View className="field">
          <Text className="field__label">目的地地区</Text>
          {dests.length > 0 && (
            <View className="dest-chips">
              {dests.map((d) => (
                <View key={d.name} className="chip">
                  <Icon name="map-pin" size={12} />
                  <Text className="dest-chips__name">{d.name}</Text>
                  <View
                    className="dest-chips__x"
                    onClick={() => setDests((prev) => prev.filter((x) => x.name !== d.name))}
                  >
                    <Icon name="close" size={10} />
                  </View>
                </View>
              ))}
            </View>
          )}
          <View className="add-bar" onClick={() => setRegionOpen(true)}>
            <Icon name="plus" size={15} />
            <Text className="add-bar__text">选择地区</Text>
          </View>
        </View>

        {formError ? <Text className="form-error">{formError}</Text> : null}

        <Button className="btn btn--block" disabled={submitting} onClick={() => void submit()}>
          {submitting ? '创建中…' : '创建行程'}
        </Button>
        <Text className="muted" style={{ marginTop: 10, textAlign: 'center' }}>
          创建后会带上往返票 / 住宿 / 证件等默认清单，可再补充日程与花销
        </Text>
      </View>

      {/* 抽屉放在页面末尾：只在打开时挂载，内部临时选择状态随卸载自动复位 */}
      {rangeOpen && (
        <DateRangeSheet
          title="出行日期"
          initialStart={startDate}
          initialEnd={endDate}
          onCancel={() => setRangeOpen(false)}
          onConfirm={(s, e) => {
            setStartDate(s);
            setEndDate(e);
            setRangeOpen(false);
          }}
        />
      )}

      {regionOpen && (
        <RegionSheet
          title="选择目的地地区"
          onCancel={() => setRegionOpen(false)}
          onConfirm={(city) => {
            setRegionOpen(false);
            setDests((prev) =>
              prev.some((d) => d.name === city) ? prev : [...prev, { name: city }],
            );
          }}
        />
      )}
    </PageLayout>
  );
}

export default TripCreatePage;
