/**
 * 出行提醒 · 微信订阅消息授权与站内降级工具（H-09）
 * ============================================================================
 * 职责：
 *   1. 在微信小程序端且配置了订阅模板 ID 时，调用 `Taro.requestSubscribeMessage`
 *      申请一次性订阅授权，并把授权结果登记到后端 `POST /subscriptions`。
 *   2. 任何非理想路径（H5 端、未配置模板 ID、基础库不支持、用户点拒绝/取消、
 *      或者后端订阅登记失败）均**优雅降级为站内提醒**（`TODO_ONLY` / `IN_APP`），
 *      绝不抛错卡死，并给出面向家庭长辈与孩子的口语化温和提示。
 */

import Taro from '@tarojs/taro';
import { api } from '../api/index';
import type {
  NotifySubscription,
  RegisterSubscriptionInput,
  SubscribeDelivery,
} from '../api/types';

export type SubscribeFallbackReason =
  | 'GRANTED'
  | 'NOT_WEAPP'
  | 'NO_TEMPLATE'
  | 'API_UNAVAILABLE'
  | 'USER_REJECTED'
  | 'REGISTER_FAILED'
  | 'REQUEST_ERROR';

export interface SubscribeAttemptResult {
  /** 写入 ReminderCreateInput.delivery，严格匹配后端枚举 NORMAL | TODO_ONLY */
  delivery: SubscribeDelivery;
  /** 前端渠道口径：微信订阅消息（WECHAT_SUBSCRIBE）或站内提醒（IN_APP） */
  channelMode: 'WECHAT_SUBSCRIBE' | 'IN_APP';
  /** 是否发生了降级 */
  degraded: boolean;
  /** 结果/降级原因分类 */
  reason: SubscribeFallbackReason;
  /** 授权并登记成功时返回订阅记录 id，创建提醒时带给后端关联额度 */
  subscriptionId?: string;
  /** 面向长辈与孩子的简体中文口语提示（无技术词、不堆 emoji） */
  hint: string;
}

export interface ReminderSubscribeDeps {
  isWeapp: boolean;
  templateId: string;
  requestSubscribeMessage?: (option: { tmplIds: string[] }) => Promise<Record<string, unknown>>;
  registerSubscription: (input: RegisterSubscriptionInput) => Promise<NotifySubscription>;
}

/** 读取订阅模板 ID（支持测试/调用方覆盖，默认取编译期注入的环境变量） */
export function getReminderTemplateId(override?: string): string {
  const raw = override ?? process.env.WECHAT_SUBSCRIBE_TEMPLATE_ID ?? '';
  return raw.trim();
}

function readErrMsg(err: unknown): string {
  if (typeof err === 'string') return err;
  if (typeof err === 'object' && err !== null) {
    const anyErr = err as { errMsg?: unknown; message?: unknown };
    if (typeof anyErr.errMsg === 'string' && anyErr.errMsg !== '') return anyErr.errMsg;
    if (typeof anyErr.message === 'string' && anyErr.message !== '') return anyErr.message;
  }
  return '';
}

function isAcceptedResult(val: unknown): boolean {
  return val === 'accept' || val === 'acceptWithAudio' || val === 'acceptWithAlert';
}

/**
 * 纯编排核心：可独立于 Taro 运行时单测所有订阅与降级分支。
 * 任何分支均保证 resolve（不 reject），确保提醒创建主流程不会被订阅授权阻断。
 */
export async function resolveReminderSubscription(
  deps: ReminderSubscribeDeps,
): Promise<SubscribeAttemptResult> {
  if (!deps.isWeapp) {
    return {
      delivery: 'TODO_ONLY',
      channelMode: 'IN_APP',
      degraded: true,
      reason: 'NOT_WEAPP',
      hint: '当前在网页端使用，已为您转为站内提醒，打开就能看到',
    };
  }

  const templateId = deps.templateId.trim();
  if (templateId === '') {
    return {
      delivery: 'TODO_ONLY',
      channelMode: 'IN_APP',
      degraded: true,
      reason: 'NO_TEMPLATE',
      hint: '微信消息推送暂未开通，已为您记为站内提醒，打开就能看到',
    };
  }

  if (typeof deps.requestSubscribeMessage !== 'function') {
    return {
      delivery: 'TODO_ONLY',
      channelMode: 'IN_APP',
      degraded: true,
      reason: 'API_UNAVAILABLE',
      hint: '当前微信版本暂不支持消息推送，已为您转为站内提醒',
    };
  }

  let subscribeRes: Record<string, unknown>;
  try {
    subscribeRes = await deps.requestSubscribeMessage({ tmplIds: [templateId] });
  } catch (err: unknown) {
    const msg = readErrMsg(err).toLowerCase();
    const isRejected = msg.includes('cancel') || msg.includes('reject') || msg.includes('deny');
    return {
      delivery: 'TODO_ONLY',
      channelMode: 'IN_APP',
      degraded: true,
      reason: isRejected ? 'USER_REJECTED' : 'REQUEST_ERROR',
      hint: isRejected
        ? '您没有开启微信通知，没关系，已为您转为站内提醒'
        : '没能开启微信推送，已为您改为站内提醒，一样不会忘',
    };
  }

  const tplStatus = subscribeRes?.[templateId];
  if (!isAcceptedResult(tplStatus)) {
    return {
      delivery: 'TODO_ONLY',
      channelMode: 'IN_APP',
      degraded: true,
      reason: 'USER_REJECTED',
      hint: '您没有开启微信通知，没关系，已为您转为站内提醒',
    };
  }

  try {
    const sub = await deps.registerSubscription({
      templateId,
      status: 'GRANTED',
      remainCount: 1,
    });
    return {
      delivery: 'NORMAL',
      channelMode: 'WECHAT_SUBSCRIBE',
      degraded: false,
      reason: 'GRANTED',
      subscriptionId: sub.id,
      hint: '已开启微信提醒，到点会给您发消息',
    };
  } catch {
    return {
      delivery: 'TODO_ONLY',
      channelMode: 'IN_APP',
      degraded: true,
      reason: 'REGISTER_FAILED',
      hint: '微信推送登记没成功，已先为您存为站内提醒，打开就能看到',
    };
  }
}

/**
 * 业务入口：在点击事件中调用，申请微信订阅消息授权并在失败时优雅降级。
 */
export function subscribeTravelReminder(options?: {
  templateId?: string;
}): Promise<SubscribeAttemptResult> {
  const taroAny = Taro as unknown as {
    requestSubscribeMessage?: (option: { tmplIds: string[] }) => Promise<Record<string, unknown>>;
  };
  const reqFn =
    typeof taroAny.requestSubscribeMessage === 'function'
      ? (opt: { tmplIds: string[] }) => taroAny.requestSubscribeMessage!(opt)
      : undefined;

  return resolveReminderSubscription({
    isWeapp: process.env.TARO_ENV === 'weapp',
    templateId: getReminderTemplateId(options?.templateId),
    requestSubscribeMessage: reqFn,
    registerSubscription: (input) => api.registerReminderSubscription(input),
  });
}

/** 返回本地当前时刻 YYYY-MM-DDTHH:mm */
export function localNowHm(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** 拆解 remindAt 为日期（YYYY-MM-DD）与时间（HH:mm） */
export function splitRemindAt(remindAt: string): { date: string; time: string } {
  const normalized = remindAt.trim();
  const date = normalized.length >= 10 ? normalized.slice(0, 10) : '';
  const time = normalized.length >= 16 ? normalized.slice(11, 16) : '09:00';
  return { date, time };
}

/** 判断提醒是否已到时间（对比本地日期时间） */
export function isReminderDue(remindAt: string, now: Date = new Date()): boolean {
  const local = remindAt.slice(0, 16);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return false;
  return local <= localNowHm(now);
}

/** 面向家庭用户的提醒时间口语展示（如「今天 09:00」「10月1日 09:00」） */
export function formatReminderTime(remindAt: string, now: Date = new Date()): string {
  const { date, time } = splitRemindAt(remindAt);
  if (date === '') return remindAt;

  const pad = (n: number): string => String(n).padStart(2, '0');
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const tomorrowDate = new Date(now.getTime() + 86_400_000);
  const tomorrow = `${tomorrowDate.getFullYear()}-${pad(tomorrowDate.getMonth() + 1)}-${pad(tomorrowDate.getDate())}`;

  if (date === today) return `今天 ${time}`;
  if (date === tomorrow) return `明天 ${time}`;

  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  if (year === now.getFullYear()) return `${month}月${day}日 ${time}`;
  return `${year}年${month}月${day}日 ${time}`;
}
