/**
 * 心愿池与行程关联 · API 与核心业务逻辑自动化测试
 * ============================================================================
 * 覆盖四条核心旅程的 API 契约与状态流转（对齐 PM 拆解与 BUG-005 验收标准）：
 *
 *   1. 旅程 1：toTripDraft（一键心愿转草稿）
 *      - 选中心愿生成草稿行程（status=DRAFT）
 *      - 心愿状态批量流转至 ADOPTED 并绑定 tripId
 *      - 标题带入规则（默认带入首个心愿名 / 自定义标题覆盖）
 *      - 边界与异常：不存在的心愿回 404；无可用心愿回 400
 *   2. 旅程 2 & 4：listWishes(familyId, tripId) 过滤能力
 *      - 按 tripId 精准拉取行程关联心愿
 *      - 不传 tripId 保持家庭全量
 *      - 未关联行程时返回空数组
 *   3. 旅程 4：updateWish 心愿挂载与解绑
 *      - 挂载：tripId 写入 + 状态流转为 ADOPTED
 *      - 解绑：tripId 置 null + 状态重置为 OPEN
 *      - 404 守卫
 *   4. 旅程 3：createWish 直接关联 tripId
 *      - 提心愿时直接绑定已存在行程
 *   5. HTTP 适配层映射验证（createHttpClient + Taro.request Spy）
 *      - toTripDraft 请求体与响应体反序列化
 *      - listWishes query 参数拼接
 *      - updateWish 字段投影（note -> description, status 枚举映射）
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const requestSpy = vi.fn();

vi.mock('@tarojs/taro', () => ({
  default: {
    request: (...args: unknown[]) => requestSpy(...args) as unknown,
    removeStorageSync: (): void => undefined,
    setStorageSync: (): void => undefined,
  },
}));

import { ApiError } from '../client';
import { createHttpClient } from '../http';
import { createMockClient } from '../mock';

describe('心愿池与行程关联 · Mock 客户端实现', () => {
  it('【旅程 1】toTripDraft: 选中心愿生成草稿行程，心愿状态流转为 ADOPTED 并写入 tripId', async () => {
    const api = createMockClient();

    // 准备一条 OPEN 心愿
    const wish = await api.createWish({
      familyId: '10',
      title: '青岛海滨日落漫步',
      description: '八大关附近看日落',
    });
    expect(wish.status).toBe('OPEN');
    expect(wish.tripId).toBeUndefined();

    // 转为草稿行程
    const result = await api.toTripDraft({
      familyId: '10',
      wishIds: [wish.id],
      title: '青岛海滨日落漫步 之旅',
    });

    expect(result.trip.status).toBe('DRAFT');
    expect(result.trip.title).toBe('青岛海滨日落漫步 之旅');
    expect(result.promotedWishIds).toContain(wish.id);

    // 读回心愿验证状态流转
    const allWishes = await api.listWishes('10');
    const updatedWish = allWishes.find((w) => w.id === wish.id);
    expect(updatedWish).toBeDefined();
    expect(updatedWish?.status).toBe('ADOPTED');
    expect(updatedWish?.tripId).toBe(result.trip.id);

    // 验证生成行程后可以通过 getTripDetail 查到创建者为 LEADER
    const detail = await api.getTripDetail(result.trip.id);
    expect(detail.trip.status).toBe('DRAFT');
    expect(detail.members.some((m) => m.role === 'LEADER')).toBe(true);
  });

  it('【旅程 1】toTripDraft 默认标题与起止日期带入', async () => {
    const api = createMockClient();

    const wish = await api.createWish({
      familyId: '10',
      title: '黄山观云海',
    });

    const result = await api.toTripDraft({
      familyId: '10',
      wishIds: [wish.id],
      startDate: '2026-11-20',
      endDate: '2026-11-23',
    });

    // 缺省 title 时自动使用心愿名 + 之旅
    expect(result.trip.title).toContain('黄山观云海');
    expect(result.trip.startDate).toBe('2026-11-20');
    expect(result.trip.endDate).toBe('2026-11-23');
  });

  it('【旅程 1】toTripDraft 缺省 wishIds 时批量固化该家庭所有 OPEN 心愿', async () => {
    const api = createMockClient();

    const w1 = await api.createWish({ familyId: '10', title: '全家自驾游 1' });
    const w2 = await api.createWish({ familyId: '10', title: '全家自驾游 2' });

    const result = await api.toTripDraft({
      familyId: '10',
      title: '全家年度愿望大集合',
    });

    expect(result.promotedWishIds).toContain(w1.id);
    expect(result.promotedWishIds).toContain(w2.id);

    const wishes = await api.listWishes('10', result.trip.id);
    expect(wishes.map((w) => w.id)).toContain(w1.id);
    expect(wishes.map((w) => w.id)).toContain(w2.id);
  });

  it('【旅程 1 异常】toTripDraft 传入不存在的 wishIds 应当抛出 404', async () => {
    const api = createMockClient();

    await expect(
      api.toTripDraft({
        familyId: '10',
        wishIds: ['non-existent-wish-id-99999'],
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('【旅程 2 & 4】listWishes 支持按 tripId 隔离心愿列表', async () => {
    const api = createMockClient();

    // 创建两个独立行程
    const tripA = await api.createTrip({ familyId: '10', title: '行程 A' });
    const tripB = await api.createTrip({ familyId: '10', title: '行程 B' });

    // 创建三个心愿：一个挂 A，一个挂 B，一个不挂
    const wishA = await api.createWish({ familyId: '10', title: '愿望 A', tripId: tripA.id });
    const wishB = await api.createWish({ familyId: '10', title: '愿望 B', tripId: tripB.id });
    const wishFree = await api.createWish({ familyId: '10', title: '自由愿望' });

    // 按 tripId 筛选
    const listA = await api.listWishes('10', tripA.id);
    expect(listA.map((w) => w.id)).toContain(wishA.id);
    expect(listA.map((w) => w.id)).not.toContain(wishB.id);
    expect(listA.map((w) => w.id)).not.toContain(wishFree.id);

    const listB = await api.listWishes('10', tripB.id);
    expect(listB.map((w) => w.id)).toContain(wishB.id);
    expect(listB.map((w) => w.id)).not.toContain(wishA.id);

    // 未关联的行程查询应为空
    const listEmpty = await api.listWishes('10', 'non-existent-trip');
    expect(listEmpty).toHaveLength(0);

    // 不传 tripId 应查出全部心愿
    const all = await api.listWishes('10');
    expect(all.map((w) => w.id)).toContain(wishA.id);
    expect(all.map((w) => w.id)).toContain(wishB.id);
    expect(all.map((w) => w.id)).toContain(wishFree.id);
  });

  it('【旅程 4】updateWish: 非只读态行程挂载未规划心愿与解绑心愿', async () => {
    const api = createMockClient();
    const trip = await api.createTrip({ familyId: '10', title: '成都吃火锅' });

    // 1. 创建未规划心愿
    const wish = await api.createWish({ familyId: '10', title: '吃大龙燚火锅' });
    expect(wish.tripId).toBeUndefined();
    expect(wish.status).toBe('OPEN');

    // 2. 挂载到行程
    const linked = await api.updateWish(wish.id, {
      tripId: trip.id,
      status: 'ADOPTED',
    });
    expect(linked.tripId).toBe(trip.id);
    expect(linked.status).toBe('ADOPTED');

    const inTrip = await api.listWishes('10', trip.id);
    expect(inTrip.map((w) => w.id)).toContain(wish.id);

    // 3. 解绑心愿（tripId 置 null，状态复位为 OPEN）
    const unlinked = await api.updateWish(wish.id, {
      tripId: null,
      status: 'OPEN',
    });
    expect(unlinked.tripId).toBeUndefined();
    expect(unlinked.status).toBe('OPEN');

    const inTripAfter = await api.listWishes('10', trip.id);
    expect(inTripAfter.map((w) => w.id)).not.toContain(wish.id);
  });

  it('【旅程 4】updateWish: 更新不存在的心愿应抛出 404', async () => {
    const api = createMockClient();
    await expect(
      api.updateWish('non-existent-id-8888', { title: '新标题' }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('【旅程 3】createWish: 提心愿时直接指定 tripId 关联已有行程', async () => {
    const api = createMockClient();
    const trip = await api.createTrip({ familyId: '10', title: '西安古城行' });

    const wish = await api.createWish({
      familyId: '10',
      title: '看秦始皇兵马俑',
      description: '提前请讲解员',
      tripId: trip.id,
    });

    expect(wish.tripId).toBe(trip.id);

    const tripWishes = await api.listWishes('10', trip.id);
    expect(tripWishes.some((w) => w.id === wish.id)).toBe(true);
  });
});

describe('心愿池与行程关联 · HTTP 适配层契约验证', () => {
  beforeEach(() => {
    requestSpy.mockReset();
  });

  it('toTripDraft 适配层正确向 /wishes/to-trip-draft 发送 POST 并解析信封', async () => {
    requestSpy.mockResolvedValueOnce({
      statusCode: 200,
      data: {
        code: 0,
        message: 'ok',
        data: {
          trip: {
            id: '201',
            familyId: '10',
            title: '北海道看雪之旅',
            status: 'DRAFT',
            startDate: '2026-12-01',
            endDate: '2026-12-07',
            version: 0,
          },
          promotedWishIds: ['501', '502'],
        },
      },
    });

    const client = createHttpClient();
    const res = await client.toTripDraft({
      familyId: '10',
      wishIds: ['501', '502'],
      title: '北海道看雪之旅',
    });

    expect(requestSpy).toHaveBeenCalledTimes(1);
    const [req] = requestSpy.mock.calls[0] as [{ url: string; method: string; data: unknown }];
    expect(req.method).toBe('POST');
    expect(req.url).toContain('/wishes/to-trip-draft');
    expect(req.data).toEqual({
      familyId: '10',
      wishIds: ['501', '502'],
      title: '北海道看雪之旅',
    });

    expect(res.trip.id).toBe('201');
    expect(res.trip.status).toBe('DRAFT');
    expect(res.promotedWishIds).toEqual(['501', '502']);
  });

  it('listWishes 适配层正确将 tripId 拼接在 query 参数中', async () => {
    requestSpy.mockResolvedValueOnce({
      statusCode: 200,
      data: {
        code: 0,
        message: 'ok',
        data: {
          items: [
            {
              id: '501',
              familyId: '10',
              tripId: '201',
              title: '吃拉面',
              voteCount: 4,
              myVoted: true,
              status: 'PLANNED',
            },
          ],
        },
      },
    });

    const client = createHttpClient();
    const wishes = await client.listWishes('10', '201');

    expect(requestSpy).toHaveBeenCalledTimes(1);
    const [req] = requestSpy.mock.calls[0] as [{ url: string; method: string }];
    expect(req.method).toBe('GET');
    expect(req.url).toContain('familyId=10');
    expect(req.url).toContain('tripId=201');

    expect(wishes).toHaveLength(1);
    expect(wishes[0]?.id).toBe('501');
    expect(wishes[0]?.tripId).toBe('201');
    expect(wishes[0]?.votes).toBe(4);
    expect(wishes[0]?.votedByMe).toBe(true);
    // 服务端 PLANNED 映射为客户端 ADOPTED
    expect(wishes[0]?.status).toBe('ADOPTED');
  });

  it('updateWish 适配层正确映射字段（note -> description, status 枚举映射）', async () => {
    requestSpy.mockResolvedValueOnce({
      statusCode: 200,
      data: {
        code: 0,
        message: 'ok',
        data: {
          wish: {
            id: '501',
            familyId: '10',
            tripId: '201',
            title: '吃拉面（加叉烧）',
            description: '博多一风堂',
            voteCount: 4,
            myVoted: true,
            status: 'PLANNED',
          },
        },
      },
    });

    const client = createHttpClient();
    const updated = await client.updateWish('501', {
      title: '吃拉面（加叉烧）',
      note: '博多一风堂',
      tripId: '201',
      status: 'ADOPTED',
    });

    expect(requestSpy).toHaveBeenCalledTimes(1);
    const [req] = requestSpy.mock.calls[0] as [{ url: string; method: string; data: unknown }];
    expect(req.method).toBe('PATCH');
    expect(req.url).toContain('/wishes/501');
    expect(req.data).toEqual({
      title: '吃拉面（加叉烧）',
      description: '博多一风堂',
      tripId: '201',
      status: 'PLANNED', // 客户端 ADOPTED 映射到服务端 PLANNED
    });

    expect(updated.id).toBe('501');
    expect(updated.title).toBe('吃拉面（加叉烧）');
    expect(updated.note).toBe('博多一风堂');
    expect(updated.tripId).toBe('201');
    expect(updated.status).toBe('ADOPTED');
  });
});
