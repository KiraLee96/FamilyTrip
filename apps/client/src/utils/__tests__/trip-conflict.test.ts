import { describe, expect, it } from 'vitest';

import type { Trip, TripParticipantBrief } from '../../api/types';
import {
  datesOverlap,
  findPlanConflicts,
  findTripConflicts,
  findTripsNeedingMembers,
  formatConflictHint,
} from '../tripConflict';

function makeTrip(overrides: Partial<Trip> & { id: string; title: string }): Trip {
  return {
    familyId: 'fam-1',
    status: 'PLANNED',
    version: 1,
    ...overrides,
  };
}

const DAD: TripParticipantBrief = { userId: 'u-dad', displayName: '爸爸' };
const MOM: TripParticipantBrief = { userId: 'u-mom', displayName: '妈妈' };
const KID: TripParticipantBrief = { userId: null, displayName: '小宝' };
const GRANDPA: TripParticipantBrief = { userId: 'u-grandpa', displayName: '爷爷' };

describe('tripConflict · 行程日期冲突温和提醒（C-06 / C-07）', () => {
  it('datesOverlap：常规重叠、边界单日重叠与无重叠判断正确', () => {
    expect(datesOverlap('2026-10-01', '2026-10-05', '2026-10-03', '2026-10-07')).toEqual({
      start: '2026-10-03',
      end: '2026-10-05',
    });
    // 边界单日重叠：10-05 重合
    expect(datesOverlap('2026-10-01', '2026-10-05', '2026-10-05', '2026-10-08')).toEqual({
      start: '2026-10-05',
      end: '2026-10-05',
    });
    // 相邻不重叠
    expect(datesOverlap('2026-10-01', '2026-10-05', '2026-10-06', '2026-10-08')).toBeNull();
    // 缺日期不重叠
    expect(datesOverlap('', '', '2026-10-01', '2026-10-05')).toBeNull();
  });

  it('C-06：日期重叠且真实成员（userId）重叠时返回冲突与口语提示', () => {
    const existing = [
      makeTrip({
        id: 't1',
        title: '国庆 · 青岛看海',
        startDate: '2026-10-01',
        endDate: '2026-10-05',
        participants: [DAD, MOM],
      }),
    ];
    const conflicts = findTripConflicts(
      {
        startDate: '2026-10-04',
        endDate: '2026-10-07',
        participants: [DAD, KID],
      },
      existing,
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.overlapStart).toBe('2026-10-04');
    expect(conflicts[0]!.overlapEnd).toBe('2026-10-05');
    expect(conflicts[0]!.overlapMemberNames).toEqual(['爸爸']);

    const hint = formatConflictHint(conflicts);
    expect(hint).toContain('国庆 · 青岛看海');
    expect(hint).toContain('10月4日至10月5日');
    expect(hint).toContain('爸爸');
    expect(hint).toContain('照常保存');
  });

  it('C-06：日期重叠且代管/虚拟成员（displayName）重叠时同样提醒', () => {
    const existing = [
      makeTrip({
        id: 't1',
        title: '周末动物园',
        startDate: '2026-06-01',
        endDate: '2026-06-01',
        participants: [GRANDPA, KID],
      }),
    ];
    const conflicts = findTripConflicts(
      {
        startDate: '2026-06-01',
        endDate: '2026-06-02',
        participants: [MOM, { userId: null, displayName: ' 小宝 ' }],
      },
      existing,
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.overlapMemberNames).toEqual(['小宝']);
  });

  it('C-07：日期重叠但同行成员完全不重叠时，绝不误报冲突', () => {
    const existing = [
      makeTrip({
        id: 't1',
        title: '爷爷杭州游',
        startDate: '2026-10-01',
        endDate: '2026-10-05',
        participants: [GRANDPA],
      }),
    ];
    const conflicts = findTripConflicts(
      {
        startDate: '2026-10-02',
        endDate: '2026-10-04',
        participants: [DAD, MOM, KID],
      },
      existing,
    );
    expect(conflicts).toEqual([]);
  });

  it('已结束/已取消的行程以及编辑自身时不报冲突', () => {
    const existing = [
      makeTrip({
        id: 't-finished',
        title: '已完成行程',
        status: 'FINISHED',
        startDate: '2026-10-01',
        endDate: '2026-10-05',
        participants: [DAD],
      }),
      makeTrip({
        id: 't-self',
        title: '编辑中的自己',
        status: 'DRAFT',
        startDate: '2026-10-01',
        endDate: '2026-10-05',
        participants: [DAD],
      }),
    ];
    const conflicts = findTripConflicts(
      {
        excludeTripId: 't-self',
        startDate: '2026-10-01',
        endDate: '2026-10-05',
        participants: [DAD],
      },
      existing,
    );
    expect(conflicts).toEqual([]);
  });

  it('兼容老后端：行程未带 participants 时，可找出待补成员 ID 并通过 membersMap 精确判冲突', () => {
    const legacyTrip = makeTrip({
      id: 't-legacy',
      title: '老接口行程',
      startDate: '2026-10-01',
      endDate: '2026-10-05',
    });
    expect(
      findTripsNeedingMembers({ startDate: '2026-10-03', endDate: '2026-10-06' }, [legacyTrip]),
    ).toEqual(['t-legacy']);

    const conflicts = findTripConflicts(
      { startDate: '2026-10-03', endDate: '2026-10-06', participants: [DAD] },
      [legacyTrip],
      { 't-legacy': [DAD, MOM] },
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.overlapMemberNames).toEqual(['爸爸']);
  });

  it('年度规划 findPlanConflicts：双向记录撞期行程，不重叠成员互不打扰', () => {
    const trips = [
      makeTrip({
        id: 'a',
        title: '云南行',
        startDate: '2026-08-01',
        endDate: '2026-08-05',
        participants: [DAD, MOM],
      }),
      makeTrip({
        id: 'b',
        title: '西安行',
        startDate: '2026-08-04',
        endDate: '2026-08-08',
        participants: [MOM, KID],
      }),
      makeTrip({
        id: 'c',
        title: '爷爷疗养',
        startDate: '2026-08-02',
        endDate: '2026-08-06',
        participants: [GRANDPA],
      }),
    ];
    const map = findPlanConflicts(trips);
    expect(map.get('a')?.map((x) => x.trip.id)).toEqual(['b']);
    expect(map.get('b')?.map((x) => x.trip.id)).toEqual(['a']);
    expect(map.has('c')).toBe(false);
  });
});
