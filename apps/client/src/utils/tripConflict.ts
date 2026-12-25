/**
 * 行程日期冲突检测与温和提醒（用例 C-06 / C-07）
 * ============================================================================
 * 规则：
 *   1. 只检查未结束的行程（DRAFT / PLANNED / ONGOING），已结束或已取消的不算冲突；
 *   2. 日期区间按闭区间 [startDate, endDate] 判定重叠（单边日期视作单日）；
 *   3. 成员不重叠不提示（C-07）：
 *      · 有 userId 的真实成员按 userId 匹配；
 *      · 无 userId 的代管/虚拟成员按去除首尾空格的 displayName 匹配；
 *      · 仅当双方都已知成员且至少有 1 位重叠成员时才提示。
 */

import type { Trip, TripParticipantBrief } from '../api/types';

export interface TripConflict {
  trip: Trip;
  overlapStart: string;
  overlapEnd: string;
  overlapMemberNames: string[];
}

export interface ConflictCandidate {
  /** 编辑已有行程时传入自身 ID，用于排除自己 */
  excludeTripId?: string;
  startDate?: string | null;
  endDate?: string | null;
  participants: TripParticipantBrief[];
}

/** 未结束行程才参与冲突提醒 */
function isActiveTrip(trip: Trip): boolean {
  return trip.status !== 'FINISHED' && trip.status !== 'CANCELLED';
}

/** 标准化日期区间；两者都空返回 null */
function normalizeRange(
  startDate?: string | null,
  endDate?: string | null,
): { start: string; end: string } | null {
  const s = (startDate ?? '').trim();
  const e = (endDate ?? '').trim();
  if (!s && !e) return null;
  const start = s || e;
  const end = e || s;
  if (end < start) return null;
  return { start, end };
}

/** 判断两个行程的日期区间是否重叠，重叠则返回交集区间 */
export function datesOverlap(
  aStart?: string | null,
  aEnd?: string | null,
  bStart?: string | null,
  bEnd?: string | null,
): { start: string; end: string } | null {
  const a = normalizeRange(aStart, aEnd);
  const b = normalizeRange(bStart, bEnd);
  if (!a || !b) return null;
  const start = a.start >= b.start ? a.start : b.start;
  const end = a.end <= b.end ? a.end : b.end;
  return start <= end ? { start, end } : null;
}

/** 成员唯一比对键：真实用户按 userId，代管/虚拟成员按昵称 */
function memberKey(m: TripParticipantBrief): string | null {
  if (m.userId !== null && m.userId !== '') return `u:${m.userId}`;
  const name = m.displayName.trim();
  return name !== '' ? `v:${name}` : null;
}

/** 求两组同行成员的交集，返回重叠成员的展示名（去重） */
export function findOverlappingMemberNames(
  a: TripParticipantBrief[],
  b: TripParticipantBrief[],
): string[] {
  if (a.length === 0 || b.length === 0) return [];
  const bMap = new Map<string, string>();
  for (const m of b) {
    const k = memberKey(m);
    if (k !== null && !bMap.has(k)) {
      bMap.set(k, m.displayName.trim() || '家人');
    }
  }
  const names: string[] = [];
  const seen = new Set<string>();
  for (const m of a) {
    const k = memberKey(m);
    if (k === null || seen.has(k)) continue;
    const matchedName = bMap.get(k);
    if (matchedName !== undefined) {
      seen.add(k);
      names.push(m.displayName.trim() || matchedName);
    }
  }
  return names;
}

/** 筛出仅日期与候选区间重叠、且自身未带 participants 的活跃行程 ID（供老后端按需补齐） */
export function findTripsNeedingMembers(
  candidate: Pick<ConflictCandidate, 'excludeTripId' | 'startDate' | 'endDate'>,
  existingTrips: Trip[],
): string[] {
  const ids: string[] = [];
  for (const t of existingTrips) {
    if (candidate.excludeTripId && t.id === candidate.excludeTripId) continue;
    if (!isActiveTrip(t)) continue;
    if (t.participants !== undefined) continue;
    if (datesOverlap(candidate.startDate, candidate.endDate, t.startDate, t.endDate)) {
      ids.push(t.id);
    }
  }
  return ids;
}

/** 检测候选行程与已有行程的冲突列表（日期重叠且成员重叠） */
export function findTripConflicts(
  candidate: ConflictCandidate,
  existingTrips: Trip[],
  membersMap?: Record<string, TripParticipantBrief[]>,
): TripConflict[] {
  if (candidate.participants.length === 0) return [];
  const conflicts: TripConflict[] = [];
  for (const t of existingTrips) {
    if (candidate.excludeTripId && t.id === candidate.excludeTripId) continue;
    if (!isActiveTrip(t)) continue;
    const overlap = datesOverlap(candidate.startDate, candidate.endDate, t.startDate, t.endDate);
    if (!overlap) continue;
    const otherMembers = t.participants ?? membersMap?.[t.id] ?? [];
    const overlapMemberNames = findOverlappingMemberNames(candidate.participants, otherMembers);
    if (overlapMemberNames.length === 0) continue;
    conflicts.push({
      trip: t,
      overlapStart: overlap.start,
      overlapEnd: overlap.end,
      overlapMemberNames,
    });
  }
  return conflicts;
}

/** 年度规划页：找出一批行程中两两存在日期重叠但缺少 participants 的行程 ID */
export function findPlanTripsNeedingMembers(trips: Trip[]): string[] {
  const active = trips.filter(isActiveTrip);
  const need = new Set<string>();
  for (let i = 0; i < active.length; i++) {
    const a = active[i]!;
    for (let j = i + 1; j < active.length; j++) {
      const b = active[j]!;
      if (!datesOverlap(a.startDate, a.endDate, b.startDate, b.endDate)) continue;
      if (a.participants === undefined) need.add(a.id);
      if (b.participants === undefined) need.add(b.id);
    }
  }
  return [...need];
}

/** 年度规划页：计算每个活跃行程对应的冲突列表 */
export function findPlanConflicts(
  trips: Trip[],
  membersMap?: Record<string, TripParticipantBrief[]>,
): Map<string, TripConflict[]> {
  const active = trips.filter(isActiveTrip);
  const map = new Map<string, TripConflict[]>();
  for (let i = 0; i < active.length; i++) {
    const a = active[i]!;
    const aMembers = a.participants ?? membersMap?.[a.id] ?? [];
    if (aMembers.length === 0) continue;
    for (let j = i + 1; j < active.length; j++) {
      const b = active[j]!;
      const overlap = datesOverlap(a.startDate, a.endDate, b.startDate, b.endDate);
      if (!overlap) continue;
      const bMembers = b.participants ?? membersMap?.[b.id] ?? [];
      const overlapMemberNames = findOverlappingMemberNames(aMembers, bMembers);
      if (overlapMemberNames.length === 0) continue;

      const listA = map.get(a.id) ?? [];
      listA.push({
        trip: b,
        overlapStart: overlap.start,
        overlapEnd: overlap.end,
        overlapMemberNames,
      });
      map.set(a.id, listA);

      const listB = map.get(b.id) ?? [];
      listB.push({
        trip: a,
        overlapStart: overlap.start,
        overlapEnd: overlap.end,
        overlapMemberNames,
      });
      map.set(b.id, listB);
    }
  }
  return map;
}

function shortDate(d: string): string {
  const parts = d.split('-');
  if (parts.length !== 3) return d;
  return `${Number(parts[1])}月${Number(parts[2])}日`;
}

/** 生成面向家人的温和冲突提醒文案（不阻断操作） */
export function formatConflictHint(conflicts: TripConflict[]): string {
  if (conflicts.length === 0) return '';
  const first = conflicts[0]!;
  const dateText =
    first.overlapStart === first.overlapEnd
      ? shortDate(first.overlapStart)
      : `${shortDate(first.overlapStart)}至${shortDate(first.overlapEnd)}`;
  const who =
    first.overlapMemberNames.length <= 2
      ? first.overlapMemberNames.join('、')
      : `${first.overlapMemberNames.slice(0, 2).join('、')}等 ${first.overlapMemberNames.length} 人`;
  const extra = conflicts.length > 1 ? `（另有 ${conflicts.length - 1} 趟行程也撞期）` : '';
  return `温馨提醒：和「${first.trip.title}」在 ${dateText} 时间撞上了，${who}也在那趟行程里${extra}。如果本来就打算这么安排，照常保存就好。`;
}
