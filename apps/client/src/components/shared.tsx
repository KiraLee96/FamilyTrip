/** 共享展示组件与格式化工具（Taro 同构版：View/Text 替代 div/span） */

import type { ReactNode } from 'react';
import { Text, View } from '@tarojs/components';

import { Icon, type IconName } from './Icon';
import { navigate } from '../nav';
import type { TripStatus, Wish } from '../api/types';

export const STATUS_TEXT: Record<TripStatus, string> = {
  DRAFT: '草稿',
  PLANNED: '已计划',
  ONGOING: '进行中',
  FINISHED: '已完成',
  CANCELLED: '已取消',
};

export function StatusChip({ status }: { status: TripStatus }) {
  return <Text className={`status status--${status}`}>{STATUS_TEXT[status]}</Text>;
}

// 纯日期逻辑已迁到 utils/dateRange（那边不依赖 Taro，可直接单测）；
// 这里原样转出，现有从 components/shared 的引用无需改动。
export { dateRange, formatDateRange, shortDate, tripDays } from '../utils/dateRange';

/** 距出发日还有几天（当天=0；已出发为负；无日期返回 null） */
export function daysUntil(d?: string | null): number | null {
  if (!d) return null;
  const today = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  const todayStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const a = Date.parse(`${todayStr}T00:00:00Z`);
  const b = Date.parse(`${d}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

/** 月份标签（1 → 1月） */
export const MONTH_LABELS: string[] = Array.from({ length: 12 }, (_, i) => `${i + 1}月`);

/** 心愿状态文案 */
export const WISH_STATUS_TEXT: Record<Wish['status'], string> = {
  OPEN: '待规划',
  ADOPTED: '已安排',
  DONE: '已实现',
  ARCHIVED: '暂不去',
};

/** 星期几 */
export function weekday(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getUTCDay()] ?? '';
}

export function Progress({ done, total, label }: { done: number; total: number; label?: string }) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <View className="progress">
      <View className="progress__bar">
        <View className="progress__fill" style={{ width: `${pct}%` }} />
      </View>
      <View className="progress__label">
        <Text>{label ?? '准备进度'}</Text>
        <Text>
          {done}/{total} · {pct}%
        </Text>
      </View>
    </View>
  );
}

export function SectionTitle({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <View className="section-title">
      <Text className="section-title__icon">
        <Icon name={icon} size={16} />
      </Text>
      {children}
    </View>
  );
}

/**
 * 「还没有家庭」提示卡（2026-11-30：新建家庭改为可选）。
 * ============================================================================
 * 不是错误态：页面照常可用，只是说明家庭会在第一次写操作时自动建好。
 * 创建 / 加入家庭的入口仍保留，用户想主动建也能随时去「我的」页。
 */
export function NoFamilyHint() {
  return (
    <View className="card">
      <Text className="card__title" style={{ display: 'block' }}>
        还没有家庭，也可以直接开始
      </Text>
      <Text className="muted" style={{ display: 'block', marginTop: 6 }}>
        第一次创建行程或提心愿时会自动建一个「我的家庭」，之后可在「我的」页改名、邀请家人。也可以现在去创建或加入家庭。
      </Text>
      <View className="add-bar" style={{ marginTop: 10 }} onClick={() => navigate('/profile')}>
        <Text className="add-bar__text">去创建或加入家庭</Text>
      </View>
    </View>
  );
}
