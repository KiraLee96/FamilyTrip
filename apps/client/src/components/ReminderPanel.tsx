/**
 * 出行提醒面板与挂载组件（notify 域 / H-09）
 * ============================================================================
 * 提供三个面向不同页面场景的导出：
 *   1. `ReminderPanel`        —— 独立完整的出行提醒管理面板（新增 / 编辑 / 标已读 / 删除）
 *   2. `PendingRemindersCard` —— 总览页顶部紧凑「待读出行提醒」卡片（有未读才显示）
 *   3. `TripReminderSection`  —— 行程详情页的折叠入口，展开后渲染 `ReminderPanel`
 *
 * 文案面向家庭长辈与孩子：简体中文口语、无技术词、不堆 emoji。
 */

import { type ReactElement, useCallback, useEffect, useMemo, useState } from 'react';
import { Input, Picker, Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';

import { api } from '../api/index';
import type { ReminderTask } from '../api/types';
import { useAsync } from '../hooks/useAsync';
import { useSession } from '../hooks/useSession';
import { navigate } from '../nav';
import { isBackendOutdated, todayYmd } from '../utils/constants';
import {
  formatReminderTime,
  isReminderDue,
  splitRemindAt,
  subscribeTravelReminder,
} from '../utils/reminderSubscribe';
import { Icon } from './Icon';

const QUICK_TITLES = ['收拾行李', '办理值机', '酒店退房', '带好证件和药'];

export interface ReminderPanelProps {
  tripId?: string;
  /** 新增提醒时的默认日期（YYYY-MM-DD） */
  defaultDate?: string;
  /** 只读态（归档行程或回忆墙入口）：不可增改删，但仍可点「知道了」标已读 */
  readonly?: boolean;
  /** 提醒变化时通知外层刷新未读计数 */
  onChanged?: () => void;
}

export function ReminderPanel({
  tripId,
  defaultDate,
  readonly = false,
  onChanged,
}: ReminderPanelProps): ReactElement {
  const me = useSession();
  const q = useAsync(
    useCallback(() => api.listReminders(tripId ? { tripId } : undefined), [tripId]),
    [tripId],
  );

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ReminderTask | null>(null);
  const [showRead, setShowRead] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [subHint, setSubHint] = useState('');

  const items = useMemo(() => q.data ?? [], [q.data]);
  const unread = useMemo(
    () => items.filter((r) => r.readAt === null && r.status !== 'CANCELLED'),
    [items],
  );
  const readList = useMemo(
    () => items.filter((r) => r.readAt !== null || r.status === 'CANCELLED'),
    [items],
  );

  const reloadAll = useCallback(() => {
    q.reload();
    onChanged?.();
  }, [q, onChanged]);

  const markRead = async (ids: string[]) => {
    if (ids.length === 0) return;
    if (ids.length === 1) setBusyId(ids[0]!);
    else setBatchBusy(true);
    try {
      await api.markRemindersRead(ids);
      void Taro.showToast({ title: '已标为知道了', icon: 'none' });
      reloadAll();
    } catch (e: unknown) {
      void Taro.showToast({
        title: e instanceof Error ? e.message : '操作没成功，请再试一次',
        icon: 'none',
      });
    } finally {
      setBusyId('');
      setBatchBusy(false);
    }
  };

  const confirmDelete = (item: ReminderTask) => {
    void Taro.showModal({
      title: '删除提醒',
      content: `确定删掉「${item.title}」吗？删掉后就不会再提醒了。`,
      confirmText: '删掉',
      confirmColor: '#d9534a',
    }).then(async (res) => {
      if (!res.confirm) return;
      setBusyId(item.id);
      try {
        await api.deleteReminder(item.id);
        void Taro.showToast({ title: '提醒已删掉', icon: 'none' });
        reloadAll();
      } catch (e: unknown) {
        void Taro.showToast({
          title: e instanceof Error ? e.message : '删掉失败，请再试一次',
          icon: 'none',
        });
      } finally {
        setBusyId('');
      }
    });
  };

  const openAdd = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (item: ReminderTask) => {
    setEditing(item);
    setFormOpen(true);
  };

  if (q.loading && q.data === undefined) {
    return (
      <View className="rm-box">
        <Text className="muted">正在查看提醒…</Text>
      </View>
    );
  }

  if (q.error) {
    return (
      <View className="rm-box">
        <Text className="muted">
          {isBackendOutdated(q.error)
            ? '提醒服务正在升级中，稍后再来看看'
            : '提醒暂时没取出来，点下面重试'}
        </Text>
        <View className="btn btn--ghost" style={{ marginTop: 8 }} onClick={q.reload}>
          <Text>重新加载</Text>
        </View>
      </View>
    );
  }

  return (
    <View className="rm-box">
      {subHint !== '' && (
        <View className="rm-notice">
          <Text className="rm-notice__text">{subHint}</Text>
          <Text className="rm-notice__close" onClick={() => setSubHint('')}>
            知道了
          </Text>
        </View>
      )}

      {unread.length > 0 && (
        <View className="rm-group-head">
          <Text className="rm-group-title">待看提醒（{unread.length}）</Text>
          {unread.length > 1 && (
            <Text
              className="rm-link"
              onClick={batchBusy ? undefined : () => void markRead(unread.map((r) => r.id))}
            >
              {batchBusy ? '处理中…' : '全部知道了'}
            </Text>
          )}
        </View>
      )}

      {unread.length === 0 && !formOpen && (
        <Text className="muted" style={{ display: 'block', fontSize: 13, marginBottom: 8 }}>
          还没有待看的提醒，出门前怕忘事可以记一条
        </Text>
      )}

      {unread.map((item) => {
        const due = isReminderDue(item.remindAt);
        const isBusy = busyId === item.id;
        return (
          <View className={`rm-item ${due ? 'rm-item--due' : ''}`} key={item.id}>
            <View className="rm-item__top">
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text className="rm-item__title">{item.title}</Text>
                <View className="rm-item__meta">
                  <Text>{formatReminderTime(item.remindAt)}</Text>
                  <Text className="rm-badge">
                    {item.delivery === 'NORMAL' ? '微信提醒' : '站内提醒'}
                  </Text>
                  {due && <Text className="rm-badge rm-badge--due">到点了</Text>}
                </View>
              </View>
              <View
                className={`btn btn--ghost rm-ack ${isBusy ? 'btn--busy' : ''}`}
                onClick={isBusy ? undefined : () => void markRead([item.id])}
              >
                <Text>{isBusy ? '处理中' : '知道了'}</Text>
              </View>
            </View>
            {item.content ? <Text className="rm-item__note">{item.content}</Text> : null}
            {!readonly && (
              <View className="rm-item__ops">
                <Text className="rm-op" onClick={() => openEdit(item)}>
                  修改
                </Text>
                <Text
                  className="rm-op rm-op--danger"
                  onClick={isBusy ? undefined : () => confirmDelete(item)}
                >
                  删除
                </Text>
              </View>
            )}
          </View>
        );
      })}

      {readList.length > 0 && (
        <View style={{ marginTop: 8 }}>
          <View className="rm-group-head" onClick={() => setShowRead((v) => !v)}>
            <Text className="muted" style={{ fontSize: 12.5 }}>
              已看过的提醒（{readList.length}）
            </Text>
            <Text className="muted" style={{ fontSize: 12.5 }}>
              {showRead ? '收起' : '展开查看'}
            </Text>
          </View>
          {showRead &&
            readList.map((item) => {
              const isBusy = busyId === item.id;
              return (
                <View className="rm-item rm-item--read" key={item.id}>
                  <View className="rm-item__top">
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text className="rm-item__title rm-item__title--read">{item.title}</Text>
                      <View className="rm-item__meta">
                        <Text>{formatReminderTime(item.remindAt)}</Text>
                        <Text className="rm-badge">已知道</Text>
                      </View>
                    </View>
                  </View>
                  {item.content ? <Text className="rm-item__note">{item.content}</Text> : null}
                  {!readonly && (
                    <View className="rm-item__ops">
                      <Text className="rm-op" onClick={() => openEdit(item)}>
                        修改
                      </Text>
                      <Text
                        className="rm-op rm-op--danger"
                        onClick={isBusy ? undefined : () => confirmDelete(item)}
                      >
                        删除
                      </Text>
                    </View>
                  )}
                </View>
              );
            })}
        </View>
      )}

      {!readonly &&
        (formOpen ? (
          <ReminderForm
            tripId={tripId}
            defaultDate={defaultDate}
            receiverId={me?.id}
            editing={editing}
            onSaved={(hint) => {
              setFormOpen(false);
              setEditing(null);
              if (hint !== '') setSubHint(hint);
              reloadAll();
            }}
            onCancel={() => {
              setFormOpen(false);
              setEditing(null);
            }}
          />
        ) : (
          <View className="add-bar" style={{ marginTop: 10, marginBottom: 0 }} onClick={openAdd}>
            <Icon name="plus" size={14} />
            <Text className="add-bar__text">添加出行提醒</Text>
          </View>
        ))}
    </View>
  );
}

/* ------------------------------------------------------------------ */

function ReminderForm({
  tripId,
  defaultDate,
  receiverId,
  editing,
  onSaved,
  onCancel,
}: {
  tripId?: string;
  defaultDate?: string;
  receiverId?: string;
  editing: ReminderTask | null;
  onSaved: (hint: string) => void;
  onCancel: () => void;
}): ReactElement {
  const initial = editing ? splitRemindAt(editing.remindAt) : null;
  const [title, setTitle] = useState(editing?.title ?? '');
  const [date, setDate] = useState(initial?.date || defaultDate || todayYmd());
  const [time, setTime] = useState(initial?.time || '09:00');
  const [content, setContent] = useState(editing?.content ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = async () => {
    const cleanTitle = title.trim();
    if (cleanTitle === '') {
      setErr('请先写一句要提醒的事');
      return;
    }
    if (date === '') {
      setErr('请选择提醒日期');
      return;
    }

    setBusy(true);
    setErr('');

    try {
      const remindAt = `${date}T${time}`;
      const cleanNote = content.trim();

      if (editing) {
        await api.updateReminder(editing.id, {
          version: editing.version,
          title: cleanTitle,
          content: cleanNote === '' ? null : cleanNote,
          remindAt,
        });
        void Taro.showToast({ title: '提醒改好了', icon: 'none' });
        onSaved('');
        return;
      }

      // 在点击事件链路中申请微信订阅授权，拒绝/不支持/H5 时自动优雅降级为站内提醒
      const subResult = await subscribeTravelReminder();

      let targetReceiverId = receiverId;
      if (!targetReceiverId) {
        const user = await api.me();
        targetReceiverId = user.id;
      }

      await api.createReminder({
        receiverId: targetReceiverId,
        ...(tripId ? { tripId } : {}),
        ...(subResult.subscriptionId ? { subscriptionId: subResult.subscriptionId } : {}),
        title: cleanTitle,
        ...(cleanNote !== '' ? { content: cleanNote } : {}),
        remindAt,
        delivery: subResult.delivery,
      });

      void Taro.showToast({ title: subResult.hint, icon: 'none', duration: 2500 });
      onSaved(subResult.hint);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : '没保存成功，请再试一次');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="rm-form">
      <View className="card__head" style={{ marginBottom: 8 }}>
        <Text className="card__title">{editing ? '修改提醒' : '记一条出行提醒'}</Text>
        <Text className="card__more" onClick={onCancel}>
          取消
        </Text>
      </View>

      {!editing && (
        <View className="rm-quick">
          {QUICK_TITLES.map((preset) => (
            <Text
              key={preset}
              className={`chip chip--tiny ${title === preset ? 'chip--on' : 'chip--plain'}`}
              onClick={() => setTitle(preset)}
            >
              {preset}
            </Text>
          ))}
        </View>
      )}

      <View className="field">
        <Text className="field__label">提醒内容</Text>
        <Input
          className="input"
          value={title}
          maxlength={64}
          onInput={(e) => setTitle(e.detail.value)}
          placeholder="如：出发前收拾行李、提前两小时到机场"
        />
      </View>

      <View className="row-between" style={{ gap: 8 }}>
        <View className="field" style={{ flex: 1.2 }}>
          <Text className="field__label">哪天提醒</Text>
          <Picker mode="date" value={date} onChange={(e) => setDate(String(e.detail.value))}>
            <View className="picker-row">
              <Text className="picker-row__val">{date}</Text>
            </View>
          </Picker>
        </View>
        <View className="field" style={{ flex: 1 }}>
          <Text className="field__label">几点提醒</Text>
          <Picker mode="time" value={time} onChange={(e) => setTime(String(e.detail.value))}>
            <View className="picker-row">
              <Text className="picker-row__val">{time}</Text>
            </View>
          </Picker>
        </View>
      </View>

      <View className="field">
        <Text className="field__label">补充说明（不填也行）</Text>
        <Input
          className="input"
          value={content}
          maxlength={200}
          onInput={(e) => setContent(e.detail.value)}
          placeholder="如：身份证放随身包里"
        />
      </View>

      {!editing && (
        <Text className="muted" style={{ display: 'block', fontSize: 11.5, marginBottom: 10 }}>
          点保存时会询问是否允许微信发提醒；如果不方便开启，会自动改成站内提醒，打开就能看见。
        </Text>
      )}

      {err ? <Text className="form-error">{err}</Text> : null}

      <View
        className={`btn btn--block ${busy ? 'btn--busy' : ''}`}
        onClick={busy ? undefined : () => void submit()}
      >
        <Text style={{ color: '#fff' }}>{busy ? '正在保存…' : '保存提醒'}</Text>
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */

/**
 * 总览页顶部「待读出行提醒」紧凑卡片：
 * 仅在存在未读/到期提醒时展示，无未读或加载中/出错时静默不打扰空白态。
 */
export function PendingRemindersCard({
  refreshKey = 0,
}: {
  refreshKey?: number;
}): ReactElement | null {
  const q = useAsync(
    useCallback(() => api.listReminders(), []),
    [],
  );
  const { reload } = q;
  const [busyId, setBusyId] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);

  useEffect(() => {
    if (refreshKey > 0) reload();
  }, [refreshKey, reload]);

  const unread = useMemo(() => {
    const rows = (q.data ?? []).filter((r) => r.readAt === null && r.status !== 'CANCELLED');
    return [...rows].sort((a, b) => {
      const aDue = isReminderDue(a.remindAt) ? 0 : 1;
      const bDue = isReminderDue(b.remindAt) ? 0 : 1;
      if (aDue !== bDue) return aDue - bDue;
      return a.remindAt.localeCompare(b.remindAt);
    });
  }, [q.data]);

  if (q.loading || q.error || unread.length === 0) return null;

  const visible = unread.slice(0, 3);
  const restCount = unread.length - visible.length;

  const markOne = async (id: string) => {
    setBusyId(id);
    try {
      await api.markRemindersRead([id]);
      void Taro.showToast({ title: '已知道了', icon: 'none' });
      q.reload();
    } catch (e: unknown) {
      void Taro.showToast({
        title: e instanceof Error ? e.message : '操作没成功',
        icon: 'none',
      });
    } finally {
      setBusyId('');
    }
  };

  const markAll = async () => {
    setBatchBusy(true);
    try {
      await api.markRemindersRead(unread.map((r) => r.id));
      void Taro.showToast({ title: '都标为知道了', icon: 'none' });
      q.reload();
    } catch (e: unknown) {
      void Taro.showToast({
        title: e instanceof Error ? e.message : '操作没成功',
        icon: 'none',
      });
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <View className="card rm-home">
      <View className="rm-home__head">
        <View className="rm-home__title-wrap">
          <Icon name="clock" size={15} />
          <Text className="rm-home__title">待看出行提醒（{unread.length}）</Text>
        </View>
        {unread.length > 1 && (
          <Text className="rm-link" onClick={batchBusy ? undefined : () => void markAll()}>
            {batchBusy ? '处理中…' : '全部知道了'}
          </Text>
        )}
      </View>

      {visible.map((item) => {
        const due = isReminderDue(item.remindAt);
        const isBusy = busyId === item.id;
        return (
          <View className="rm-home__row" key={item.id}>
            <View
              style={{ flex: 1, minWidth: 0 }}
              onClick={item.tripId ? () => navigate(`/trips/${item.tripId}`) : undefined}
            >
              <Text className="rm-home__item-title">{item.title}</Text>
              <View className="rm-item__meta">
                <Text>{formatReminderTime(item.remindAt)}</Text>
                {due && <Text className="rm-badge rm-badge--due">已到点</Text>}
              </View>
            </View>
            <View
              className={`btn btn--ghost rm-ack ${isBusy ? 'btn--busy' : ''}`}
              onClick={isBusy ? undefined : () => void markOne(item.id)}
            >
              <Text>{isBusy ? '…' : '知道了'}</Text>
            </View>
          </View>
        );
      })}

      {restCount > 0 && (
        <Text className="muted" style={{ display: 'block', fontSize: 12, marginTop: 6 }}>
          还有 {restCount} 条提醒，点上面对应提醒可查看所属行程
        </Text>
      )}
    </View>
  );
}

/* ------------------------------------------------------------------ */

/**
 * 行程详情页折叠入口：默认收起成一行轻卡片，点击展开完整的 `ReminderPanel`。
 */
export function TripReminderSection({
  tripId,
  defaultDate,
  readonly = false,
}: {
  tripId: string;
  defaultDate?: string;
  readonly?: boolean;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const q = useAsync(
    useCallback(() => api.listReminders({ tripId }), [tripId]),
    [tripId],
  );

  const unreadCount = useMemo(
    () => (q.data ?? []).filter((r) => r.readAt === null && r.status !== 'CANCELLED').length,
    [q.data],
  );

  return (
    <View className="card rm-fold">
      <View className="rm-fold__head" onClick={() => setOpen((v) => !v)}>
        <View className="rm-fold__left">
          <Icon name="clock" size={15} />
          <Text className="card__title">出行提醒</Text>
          {unreadCount > 0 && <Text className="rm-badge rm-badge--due">{unreadCount} 条待看</Text>}
        </View>
        <Text className="card__more">{open ? '收起' : readonly ? '查看' : '查看 / 添加'}</Text>
      </View>

      {open && (
        <View style={{ marginTop: 10 }}>
          <ReminderPanel
            tripId={tripId}
            defaultDate={defaultDate}
            readonly={readonly}
            onChanged={q.reload}
          />
        </View>
      )}
    </View>
  );
}
