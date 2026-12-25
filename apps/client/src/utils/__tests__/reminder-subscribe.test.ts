/**
 * 微信订阅消息授权与站内提醒降级（H-09）· 单元测试
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const requestSubscribeMessageSpy = vi.fn();
const requestSpy = vi.fn();

vi.mock('@tarojs/taro', () => ({
  default: {
    requestSubscribeMessage: (...args: unknown[]) => requestSubscribeMessageSpy(...args) as unknown,
    request: (...args: unknown[]) => requestSpy(...args) as unknown,
    removeStorageSync: (): void => undefined,
    setStorageSync: (): void => undefined,
    getStorageSync: (): string => '',
  },
}));

import type { NotifySubscription, RegisterSubscriptionInput } from '../../api/types';
import {
  formatReminderTime,
  isReminderDue,
  resolveReminderSubscription,
  splitRemindAt,
  subscribeTravelReminder,
  type ReminderSubscribeDeps,
} from '../reminderSubscribe';

function makeSub(overrides: Partial<NotifySubscription> = {}): NotifySubscription {
  return {
    id: '8801',
    userId: '1',
    templateId: 'tpl_trip_01',
    status: 'GRANTED',
    grantedAt: '2026-10-01T08:00:00.000Z',
    expireAt: null,
    remainCount: 1,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-01T08:00:00.000Z',
    ...overrides,
  };
}

function makeDeps(overrides: Partial<ReminderSubscribeDeps> = {}): ReminderSubscribeDeps {
  return {
    isWeapp: true,
    templateId: 'tpl_trip_01',
    requestSubscribeMessage: vi.fn(async () => ({ tpl_trip_01: 'accept' })),
    registerSubscription: vi.fn(async (input: RegisterSubscriptionInput) =>
      makeSub({ templateId: input.templateId, status: input.status }),
    ),
    ...overrides,
  };
}

describe('resolveReminderSubscription · H-09 订阅消息降级链路', () => {
  it('小程序端配置模板 ID 且用户同意授权时，登记订阅并走 NORMAL / WECHAT_SUBSCRIBE', async () => {
    const deps = makeDeps();
    const res = await resolveReminderSubscription(deps);

    expect(res.delivery).toBe('NORMAL');
    expect(res.channelMode).toBe('WECHAT_SUBSCRIBE');
    expect(res.degraded).toBe(false);
    expect(res.reason).toBe('GRANTED');
    expect(res.subscriptionId).toBe('8801');
    expect(deps.requestSubscribeMessage).toHaveBeenCalledWith({ tmplIds: ['tpl_trip_01'] });
    expect(deps.registerSubscription).toHaveBeenCalledWith({
      templateId: 'tpl_trip_01',
      status: 'GRANTED',
      remainCount: 1,
    });
  });

  it('H5 网页端直接降级为站内提醒（TODO_ONLY / IN_APP），不调微信授权', async () => {
    const deps = makeDeps({ isWeapp: false });
    const res = await resolveReminderSubscription(deps);

    expect(res.delivery).toBe('TODO_ONLY');
    expect(res.channelMode).toBe('IN_APP');
    expect(res.degraded).toBe(true);
    expect(res.reason).toBe('NOT_WEAPP');
    expect(deps.requestSubscribeMessage).not.toHaveBeenCalled();
    expect(deps.registerSubscription).not.toHaveBeenCalled();
  });

  it('未配置模板 ID 时自动降级为站内提醒（NO_TEMPLATE）', async () => {
    const deps = makeDeps({ templateId: '   ' });
    const res = await resolveReminderSubscription(deps);

    expect(res.delivery).toBe('TODO_ONLY');
    expect(res.channelMode).toBe('IN_APP');
    expect(res.degraded).toBe(true);
    expect(res.reason).toBe('NO_TEMPLATE');
    expect(deps.requestSubscribeMessage).not.toHaveBeenCalled();
  });

  it('环境不支持 requestSubscribeMessage 时降级为站内提醒（API_UNAVAILABLE）', async () => {
    const deps = makeDeps({ requestSubscribeMessage: undefined });
    const res = await resolveReminderSubscription(deps);

    expect(res.delivery).toBe('TODO_ONLY');
    expect(res.channelMode).toBe('IN_APP');
    expect(res.degraded).toBe(true);
    expect(res.reason).toBe('API_UNAVAILABLE');
  });

  it('用户点拒绝（reject）或关闭（ban）时降级为站内提醒，绝不报错卡死', async () => {
    const deps = makeDeps({
      requestSubscribeMessage: vi.fn(async () => ({ tpl_trip_01: 'reject' })),
    });
    const res = await resolveReminderSubscription(deps);

    expect(res.delivery).toBe('TODO_ONLY');
    expect(res.channelMode).toBe('IN_APP');
    expect(res.degraded).toBe(true);
    expect(res.reason).toBe('USER_REJECTED');
    expect(deps.registerSubscription).not.toHaveBeenCalled();
  });

  it('requestSubscribeMessage 抛出拒绝或未知异常时均平滑降级', async () => {
    const cancelled = await resolveReminderSubscription(
      makeDeps({
        requestSubscribeMessage: vi.fn(async () => {
          const err = new Error('fail') as Error & { errMsg: string };
          err.errMsg = 'requestSubscribeMessage:fail cancel';
          throw err;
        }),
      }),
    );
    expect(cancelled.delivery).toBe('TODO_ONLY');
    expect(cancelled.channelMode).toBe('IN_APP');
    expect(cancelled.reason).toBe('USER_REJECTED');

    const failed = await resolveReminderSubscription(
      makeDeps({
        requestSubscribeMessage: vi.fn(async () => {
          throw new Error('requestSubscribeMessage:fail template not found');
        }),
      }),
    );
    expect(failed.delivery).toBe('TODO_ONLY');
    expect(failed.channelMode).toBe('IN_APP');
    expect(failed.reason).toBe('REQUEST_ERROR');
  });

  it('微信授权同意但后端登记订阅失败时，兜底降级为站内提醒（REGISTER_FAILED）', async () => {
    const deps = makeDeps({
      registerSubscription: vi.fn(async () => {
        throw new Error('network error');
      }),
    });
    const res = await resolveReminderSubscription(deps);

    expect(res.delivery).toBe('TODO_ONLY');
    expect(res.channelMode).toBe('IN_APP');
    expect(res.degraded).toBe(true);
    expect(res.reason).toBe('REGISTER_FAILED');
    expect(res.subscriptionId).toBeUndefined();
  });
});

describe('subscribeTravelReminder · Taro 运行时集成', () => {
  beforeEach(() => {
    requestSubscribeMessageSpy.mockReset();
    requestSpy.mockReset();
  });

  it('默认非 weapp 环境下安全降级而不调用 Taro.requestSubscribeMessage', async () => {
    const res = await subscribeTravelReminder({ templateId: 'tpl_trip_01' });
    expect(res.delivery).toBe('TODO_ONLY');
    expect(res.channelMode).toBe('IN_APP');
    expect(res.degraded).toBe(true);
    expect(requestSubscribeMessageSpy).not.toHaveBeenCalled();
  });

  it('在 weapp 环境且配置模板 ID 时调用 Taro.requestSubscribeMessage 并回传后端', async () => {
    const prevEnv = process.env.TARO_ENV;
    process.env.TARO_ENV = 'weapp';
    try {
      requestSubscribeMessageSpy.mockResolvedValueOnce({ tpl_trip_01: 'accept' });
      requestSpy.mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            subscription: makeSub({ id: '9911' }),
          },
        },
      });

      const res = await subscribeTravelReminder({ templateId: 'tpl_trip_01' });
      expect(requestSubscribeMessageSpy).toHaveBeenCalledWith({ tmplIds: ['tpl_trip_01'] });
      expect(res.delivery).toBe('NORMAL');
      expect(res.channelMode).toBe('WECHAT_SUBSCRIBE');
      expect(res.subscriptionId).toBe('9911');
    } finally {
      process.env.TARO_ENV = prevEnv;
    }
  });
});

describe('提醒时间格式化与到期判定', () => {
  const now = new Date(2026, 9, 1, 10, 30); // 2026-10-01 10:30

  it('splitRemindAt 正确解析 ISO 与 YYYY-MM-DDTHH:mm', () => {
    expect(splitRemindAt('2026-10-02T08:15:00.000Z')).toEqual({
      date: '2026-10-02',
      time: '08:15',
    });
    expect(splitRemindAt('2026-10-02T08:15')).toEqual({ date: '2026-10-02', time: '08:15' });
  });

  it('formatReminderTime 给出今天/明天/同年/跨年的口语时间', () => {
    expect(formatReminderTime('2026-10-01T14:00:00.000Z', now)).toBe('今天 14:00');
    expect(formatReminderTime('2026-10-02T09:00:00.000Z', now)).toBe('明天 09:00');
    expect(formatReminderTime('2026-10-05T07:30:00.000Z', now)).toBe('10月5日 07:30');
    expect(formatReminderTime('2027-02-13T20:00:00.000Z', now)).toBe('2027年2月13日 20:00');
  });

  it('isReminderDue 按本地日期时间准确判定是否到点', () => {
    expect(isReminderDue('2026-10-01T10:30:00.000Z', now)).toBe(true);
    expect(isReminderDue('2026-10-01T09:00:00.000Z', now)).toBe(true);
    expect(isReminderDue('2026-10-01T10:31:00.000Z', now)).toBe(false);
  });
});
