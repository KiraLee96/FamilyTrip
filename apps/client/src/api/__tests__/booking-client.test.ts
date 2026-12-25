/**
 * booking 域客户端单元测试
 * ============================================================================
 * 覆盖：
 *   1. toBooking 映射（BigInt 金额按币种精度还原、时间裁剪、密文列剥离、脱敏/缺省兼容）
 *   2. createHttpClient 请求路径、includeSecrets 默认参数与响应信封拆包
 *   3. createMockClient 增删改查、CAS 版本冲突与按订单号盲索引等价查询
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
import { createHttpClient, toBooking } from '../http';
import { createMockClient } from '../mock';

function respondWith(env: unknown): void {
  requestSpy.mockResolvedValueOnce({ statusCode: 200, data: env });
}

describe('toBooking · 后端行投影', () => {
  it('正确映射完整字段、ISO 本地时间与币种精度金额，并剔除密文列', () => {
    const raw: Record<string, unknown> = {
      id: '9001',
      tripId: '102',
      familyId: '10',
      createdBy: '1',
      type: 'FLIGHT',
      title: '北京 → 西安 CA1201',
      provider: '中国国航',
      orderNo: 'CA-ORDER-888',
      orderLink: 'https://airchina.example/888',
      contact: '95583',
      startAt: '2027-02-14T08:30:00.000Z',
      endAt: '2027-02-14T10:45:00.000Z',
      amount: '168000',
      currency: 'cny',
      status: 'CONFIRMED',
      note: '提前 2 小时值机',
      version: 2,
      createdAt: '2026-12-10T09:00:00.000Z',
      updatedAt: '2026-12-11T09:00:00.000Z',
      // 模拟意外透出的密文/盲索引列，必须被白名单投影剔除
      orderNoEnc: 'cipher-1',
      orderLinkEnc: 'cipher-2',
      contactEnc: 'cipher-3',
      orderNoBlind: 'blind-hash',
    };

    const booking = toBooking(raw);
    expect(booking).toEqual({
      id: '9001',
      tripId: '102',
      familyId: '10',
      createdBy: '1',
      type: 'FLIGHT',
      title: '北京 → 西安 CA1201',
      provider: '中国国航',
      orderNo: 'CA-ORDER-888',
      orderLink: 'https://airchina.example/888',
      contact: '95583',
      startAt: '2027-02-14T08:30',
      endAt: '2027-02-14T10:45',
      amount: '1680.00',
      currency: 'CNY',
      status: 'CONFIRMED',
      note: '提前 2 小时值机',
      version: 2,
      createdAt: '2026-12-10T09:00:00.000Z',
      updatedAt: '2026-12-11T09:00:00.000Z',
    });
    expect(Object.keys(booking)).not.toContain('orderNoEnc');
    expect(Object.keys(booking)).not.toContain('orderLinkEnc');
    expect(Object.keys(booking)).not.toContain('contactEnc');
    expect(Object.keys(booking)).not.toContain('orderNoBlind');
  });

  it('按币种精度格式化金额（JPY 零小数、BHD 三小数），无金额时不生成 amount', () => {
    const jpy = toBooking({
      id: '1',
      tripId: '2',
      familyId: '3',
      type: 'HOTEL',
      title: '东京民宿',
      amount: '12000',
      currency: 'JPY',
      status: 'PENDING',
      version: 0,
    });
    expect(jpy.amount).toBe('12000');

    const bhd = toBooking({
      id: '2',
      tripId: '2',
      familyId: '3',
      type: 'CAR',
      title: '租车',
      amount: '1234',
      currency: 'BHD',
      status: 'PENDING',
      version: 0,
    });
    expect(bhd.amount).toBe('1.234');

    const noAmt = toBooking({
      id: '3',
      tripId: '2',
      familyId: '3',
      type: 'OTHER',
      title: '免费预约',
      amount: null,
      currency: 'CNY',
      status: 'PENDING',
      version: 0,
    });
    expect(noAmt.amount).toBeUndefined();
  });

  it('兼容未返回敏感字段、null 或脱敏占位，并兜底未知枚举', () => {
    const masked = toBooking({
      id: '4',
      tripId: '2',
      familyId: '3',
      type: 'UNKNOWN_TYPE',
      title: '景区预约',
      orderNo: '***',
      orderLink: null,
      status: 'UNKNOWN_STATUS',
      version: 0,
    });

    expect(masked.type).toBe('OTHER');
    expect(masked.status).toBe('PENDING');
    expect(masked.currency).toBe('CNY');
    expect(masked.orderNo).toBe('***');
    expect(masked.orderLink).toBeUndefined();
    expect(masked.contact).toBeUndefined();
  });
});

describe('createHttpClient · booking 请求与信封解析', () => {
  beforeEach(() => {
    requestSpy.mockReset();
  });

  it('listBookings 默认带 includeSecrets=true 并拆包 {items,meta}', async () => {
    respondWith({
      code: 0,
      message: 'ok',
      data: {
        items: [
          {
            id: '11',
            tripId: '102',
            familyId: '10',
            type: 'HOTEL',
            title: '古城民宿',
            orderNo: 'ORD-11',
            amount: '58000',
            currency: 'CNY',
            status: 'CONFIRMED',
            version: 1,
          },
        ],
        meta: { page: 1, pageSize: 20, total: 1 },
      },
    });
    const client = createHttpClient();

    const list = await client.listBookings('102');
    expect(list).toHaveLength(1);
    expect(list[0]?.orderNo).toBe('ORD-11');
    expect(list[0]?.amount).toBe('580.00');

    const [req] = requestSpy.mock.calls[0] as [{ url: string; method: string }];
    expect(req.method).toBe('GET');
    expect(req.url).toContain('/bookings?tripId=102&includeSecrets=true');
  });

  it('createBooking / updateBooking / deleteBooking 拆包与错误处理一致', async () => {
    const client = createHttpClient();

    respondWith({
      code: 0,
      message: 'ok',
      data: {
        booking: {
          id: '12',
          tripId: '102',
          familyId: '10',
          type: 'TICKET',
          title: '兵马俑门票',
          amount: '48000',
          currency: 'CNY',
          status: 'PENDING',
          version: 0,
        },
      },
    });
    const created = await client.createBooking({
      tripId: '102',
      familyId: '10',
      type: 'TICKET',
      title: '兵马俑门票',
      amount: '480',
      currency: 'CNY',
    });
    expect(created.id).toBe('12');
    expect(created.amount).toBe('480.00');

    respondWith({
      code: 0,
      message: 'ok',
      data: {
        booking: {
          id: '12',
          tripId: '102',
          familyId: '10',
          type: 'TICKET',
          title: '兵马俑门票（已出票）',
          status: 'CONFIRMED',
          version: 1,
        },
      },
    });
    const updated = await client.updateBooking('12', {
      version: 0,
      title: '兵马俑门票（已出票）',
      status: 'CONFIRMED',
    });
    expect(updated.version).toBe(1);
    expect(updated.status).toBe('CONFIRMED');

    respondWith({ code: 0, message: 'ok', data: null });
    await expect(client.deleteBooking('12')).resolves.toBeUndefined();

    respondWith({ code: 4090, message: '该预订已被他人修改，请刷新后重试', data: null });
    await expect(client.updateBooking('12', { version: 0, title: '旧版本' })).rejects.toMatchObject(
      {
        name: 'ApiError',
        code: 4090,
      },
    );
  });

  it('findBookingByOrderNo 正确传递 familyId + tripId + orderNo 并解析命中与未命中', async () => {
    const client = createHttpClient();

    respondWith({
      code: 0,
      message: 'ok',
      data: {
        found: true,
        booking: {
          id: '13',
          tripId: '102',
          familyId: '10',
          type: 'TRAIN',
          title: 'G87',
          orderNo: 'E88201947',
          status: 'CONFIRMED',
          version: 0,
        },
      },
    });
    const hit = await client.findBookingByOrderNo({
      familyId: '10',
      tripId: '102',
      orderNo: 'E88201947',
    });
    expect(hit.found).toBe(true);
    expect(hit.booking?.orderNo).toBe('E88201947');

    const [req] = requestSpy.mock.calls[0] as [
      { url: string; method: string; data: Record<string, unknown> },
    ];
    expect(req.method).toBe('POST');
    expect(req.url).toContain('/bookings/find-by-order-no');
    expect(req.data).toEqual({ familyId: '10', tripId: '102', orderNo: 'E88201947' });

    respondWith({
      code: 0,
      message: 'ok',
      data: { found: false, booking: null },
    });
    const miss = await client.findBookingByOrderNo({
      familyId: '10',
      tripId: '102',
      orderNo: 'NOT-EXIST',
    });
    expect(miss).toEqual({ found: false, booking: null });
  });
});

describe('createMockClient · booking CRUD 与按订单号查询', () => {
  it('支持列表、includeSecrets 开关、新增、CAS 更新、盲索引查询与删除', async () => {
    const mock = createMockClient();

    const initial = await mock.listBookings('102');
    expect(initial.length).toBeGreaterThanOrEqual(2);
    expect(initial.some((b) => b.orderNo === 'E88201947')).toBe(true);

    const noSecrets = await mock.listBookings('102', { includeSecrets: false });
    expect(noSecrets.every((b) => b.orderNo === undefined)).toBe(true);

    const created = await mock.createBooking({
      tripId: '102',
      familyId: '10',
      type: 'CAR',
      title: '西安北站租车',
      provider: '一嗨租车',
      orderNo: 'EHAI-2027-01',
      contact: '400-888-6608',
      startAt: '2027-02-14T13:30',
      endAt: '2027-02-17T12:00',
      amount: '960',
      currency: 'CNY',
      note: 'SUV 含儿童座椅',
    });
    expect(created.version).toBe(0);
    expect(created.status).toBe('PENDING');
    expect(created.amount).toBe('960.00');

    // 按订单号查找：全三元命中返回 true；任一低基数盐不匹配则不命中
    const found = await mock.findBookingByOrderNo({
      familyId: '10',
      tripId: '102',
      orderNo: 'EHAI-2027-01',
    });
    expect(found.found).toBe(true);
    expect(found.booking?.id).toBe(created.id);

    const wrongTrip = await mock.findBookingByOrderNo({
      familyId: '10',
      tripId: '103',
      orderNo: 'EHAI-2027-01',
    });
    expect(wrongTrip).toEqual({ found: false, booking: null });

    // CAS 更新成功 + 清空可空字段
    const updated = await mock.updateBooking(created.id, {
      version: created.version,
      status: 'CONFIRMED',
      note: null,
    });
    expect(updated.version).toBe(1);
    expect(updated.status).toBe('CONFIRMED');
    expect(updated.note).toBeUndefined();

    // 过期 version 触发 409
    await expect(
      mock.updateBooking(created.id, { version: 0, title: '过期写入' }),
    ).rejects.toBeInstanceOf(ApiError);

    // 删除后不再可查
    await mock.deleteBooking(created.id);
    const afterDeleteList = await mock.listBookings('102');
    expect(afterDeleteList.some((b) => b.id === created.id)).toBe(false);

    const afterDeleteFind = await mock.findBookingByOrderNo({
      familyId: '10',
      tripId: '102',
      orderNo: 'EHAI-2027-01',
    });
    expect(afterDeleteFind).toEqual({ found: false, booking: null });
  });
});
