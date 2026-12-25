/**
 * 行程预订 / 订单管理面板（booking 域）
 * ============================================================================
 * 面向家庭长辈与孩子的口语化设计：
 *   · 集中收纳本趟出行的机票、火车、酒店、租车、门票等订单信息；
 *   · 展示订单号 / 联系客服 / 订单链接并支持一键复制，出发时不用再翻聊天记录；
 *   · 支持「按订单号快速查找」（走后端盲索引）；
 *   · 非只读模式下支持新增、编辑（CAS version 校验）与二次确认删除。
 */

import { useCallback, useMemo, useState } from 'react';
import { Input, Picker, Text, Textarea, View } from '@tarojs/components';
import Taro from '@tarojs/taro';

import { api } from '../api/index';
import type {
  Booking,
  BookingCreateInput,
  BookingStatus,
  BookingType,
  BookingUpdateInput,
} from '../api/types';
import { useAsync } from '../hooks/useAsync';
import { copyText } from '../utils/clipboard';
import { todayYmd } from '../utils/constants';
import { Icon, type IconName } from './Icon';
import { Empty, ErrorBox, Loading } from './Loading';

export interface BookingPanelProps {
  tripId: string;
  familyId: string;
  /** 只读模式（回忆墙或已结束/取消的行程）：仅查看、复制与按订单号查找 */
  readonly?: boolean;
  /** 行程默认出发日期（新增预订选择时间时作初始日期） */
  defaultDate?: string;
}

const BOOKING_TYPE_ORDER: readonly BookingType[] = [
  'FLIGHT',
  'TRAIN',
  'HOTEL',
  'CAR',
  'TICKET',
  'OTHER',
];

const BOOKING_TYPE_META: Record<BookingType, { label: string; icon: IconName }> = {
  FLIGHT: { label: '机票', icon: 'flight' },
  TRAIN: { label: '火车', icon: 'train' },
  HOTEL: { label: '酒店', icon: 'hotel' },
  CAR: { label: '租车', icon: 'car' },
  TICKET: { label: '门票', icon: 'ticket' },
  OTHER: { label: '其他', icon: 'package' },
};

const BOOKING_STATUS_ORDER: readonly BookingStatus[] = [
  'PENDING',
  'CONFIRMED',
  'CANCELLED',
  'REFUNDED',
];

const BOOKING_STATUS_LABEL: Record<BookingStatus, string> = {
  PENDING: '待确认',
  CONFIRMED: '已确认',
  CANCELLED: '已取消',
  REFUNDED: '已退款',
};

const CURRENCY_OPTIONS = ['CNY', 'HKD', 'JPY', 'USD', 'EUR', 'KRW', 'THB', 'SGD'] as const;

const CURRENCY_LABEL: Record<string, string> = {
  CNY: '人民币 (CNY)',
  HKD: '港币 (HKD)',
  JPY: '日元 (JPY)',
  USD: '美元 (USD)',
  EUR: '欧元 (EUR)',
  KRW: '韩元 (KRW)',
  THB: '泰铢 (THB)',
  SGD: '新加坡元 (SGD)',
};

/** 格式化预订金额：人民币用 ¥，其余币种带三位代码 */
function formatBookingAmount(amount: string | undefined, currency: string): string {
  if (!amount) return '';
  const code = (currency || 'CNY').toUpperCase();
  return code === 'CNY' ? `¥${amount}` : `${code} ${amount}`;
}

/** 格式化起止时间：2027-02-14T08:30 → 2027-02-14 08:30，同日省略重复日期 */
function formatBookingTime(startAt?: string, endAt?: string): string {
  const fmt = (v: string): string => v.replace('T', ' ').slice(0, 16);
  if (!startAt && !endAt) return '';
  if (startAt && !endAt) return fmt(startAt);
  if (!startAt && endAt) return `至 ${fmt(endAt)}`;
  const s = fmt(startAt!);
  const e = fmt(endAt!);
  if (s.slice(0, 10) === e.slice(0, 10) && e.length >= 16) {
    return `${s} ~ ${e.slice(11, 16)}`;
  }
  return `${s} ~ ${e}`;
}

/** 编辑态金额预填：后端 schema 要求非负整数，把 ".00" 等小数位归一为整数文本 */
function toEditableAmount(amount?: string): string {
  if (!amount) return '';
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return '';
  return String(Math.round(n));
}

/** 拆分 YYYY-MM-DDTHH:mm 为日期与时间两段 */
function splitDateTime(val?: string): { date: string; time: string } {
  if (!val) return { date: '', time: '' };
  const clean = val.trim();
  const date = clean.slice(0, 10);
  const time = clean.length >= 16 ? clean.slice(11, 16) : '';
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
    time: /^\d{2}:\d{2}$/.test(time) ? time : '',
  };
}

export function BookingPanel({
  tripId,
  familyId,
  readonly = false,
  defaultDate,
}: BookingPanelProps) {
  const q = useAsync(
    useCallback(() => api.listBookings(tripId), [tripId]),
    [tripId],
  );

  const [typeFilter, setTypeFilter] = useState<'ALL' | BookingType>('ALL');
  const [mode, setMode] = useState<'idle' | 'add'>('idle');
  const [editingId, setEditingId] = useState<string | null>(null);

  // 按订单号快速查找
  const [searchInput, setSearchInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<
    | { state: 'idle' }
    | { state: 'found'; booking: Booking }
    | { state: 'not_found' }
    | { state: 'error'; message: string }
  >({ state: 'idle' });

  const handleFindByOrderNo = useCallback(async () => {
    const orderNo = searchInput.trim();
    if (orderNo === '') {
      void Taro.showToast({ title: '先输入订单号再查找', icon: 'none' });
      return;
    }
    setSearching(true);
    try {
      const res = await api.findBookingByOrderNo({ familyId, tripId, orderNo });
      if (res.found && res.booking) {
        setSearchResult({ state: 'found', booking: res.booking });
      } else {
        setSearchResult({ state: 'not_found' });
      }
    } catch (e: unknown) {
      setSearchResult({
        state: 'error',
        message: e instanceof Error ? e.message : '查找失败，请稍后再试',
      });
    } finally {
      setSearching(false);
    }
  }, [familyId, tripId, searchInput]);

  const clearSearch = useCallback(() => {
    setSearchInput('');
    setSearchResult({ state: 'idle' });
  }, []);

  const handleDelete = useCallback(
    (b: Booking) => {
      void Taro.showModal({
        title: '删除预订',
        content: `确定删除「${b.title}」？删掉后就找不回来了。`,
        confirmText: '删除',
        confirmColor: '#e5484d',
      }).then(async (res) => {
        if (!res.confirm) return;
        try {
          await api.deleteBooking(b.id);
          void Taro.showToast({ title: '已删除', icon: 'none' });
          if (searchResult.state === 'found' && searchResult.booking.id === b.id) {
            setSearchResult({ state: 'idle' });
          }
          q.reload();
        } catch (e: unknown) {
          void Taro.showToast({
            title: e instanceof Error ? e.message : '删除失败',
            icon: 'none',
          });
        }
      });
    },
    [q, searchResult],
  );

  const items = q.data ?? [];
  const filteredItems = useMemo(() => {
    if (typeFilter === 'ALL') return items;
    return items.filter((b) => b.type === typeFilter);
  }, [items, typeFilter]);

  if (q.loading) return <Loading text="正在读取预订…" />;
  if (q.error) return <ErrorBox message={q.error} onRetry={q.reload} />;

  return (
    <>
      {/* 按订单号快速查找 */}
      <View className="card booking-search">
        <Text className="booking-search__label">按订单号找预订</Text>
        <View className="booking-search__row">
          <Input
            className="input booking-search__input"
            value={searchInput}
            onInput={(e) => {
              setSearchInput(e.detail.value);
              if (searchResult.state !== 'idle') setSearchResult({ state: 'idle' });
            }}
            placeholder="输入完整订单号，直接定位那一张"
            confirmType="search"
            onConfirm={() => void handleFindByOrderNo()}
          />
          <View
            className={`btn booking-search__btn ${searching ? 'btn--busy' : ''}`}
            onClick={searching ? undefined : () => void handleFindByOrderNo()}
          >
            {searching ? '查找中' : '查找'}
          </View>
          {(searchInput !== '' || searchResult.state !== 'idle') && (
            <View className="btn btn--ghost booking-search__clear" onClick={clearSearch}>
              清空
            </View>
          )}
        </View>

        {searchResult.state === 'not_found' && (
          <Text className="booking-search__hint">
            没有找到这个订单号对应的预订，请核对订单号是否完整。
          </Text>
        )}
        {searchResult.state === 'error' && (
          <Text className="form-error">{searchResult.message}</Text>
        )}
      </View>

      {searchResult.state === 'found' && (
        <View className="booking-hit">
          <View className="row-between booking-hit__head">
            <Text className="booking-hit__title">找到这条预订</Text>
            <Text className="card__more" onClick={clearSearch}>
              收起查找结果
            </Text>
          </View>
          <BookingCard
            booking={searchResult.booking}
            readonly={readonly}
            onEdit={() => {
              setEditingId(searchResult.booking.id);
              setSearchResult({ state: 'idle' });
            }}
            onDelete={() => handleDelete(searchResult.booking)}
          />
        </View>
      )}

      {/* 按类型筛选 */}
      {items.length > 0 && (
        <View className="filter-bar">
          <Text
            className={`chip ${typeFilter === 'ALL' ? 'chip--on' : 'chip--plain'}`}
            onClick={() => setTypeFilter('ALL')}
          >
            全部 ({items.length})
          </Text>
          {BOOKING_TYPE_ORDER.map((t) => {
            const count = items.filter((b) => b.type === t).length;
            if (count === 0) return null;
            return (
              <Text
                key={t}
                className={`chip ${typeFilter === t ? 'chip--on' : 'chip--plain'}`}
                onClick={() => setTypeFilter(typeFilter === t ? 'ALL' : t)}
              >
                {BOOKING_TYPE_META[t].label} ({count})
              </Text>
            );
          })}
        </View>
      )}

      {/* 预订列表 */}
      {filteredItems.length === 0 ? (
        <View className="card card--flush">
          <Empty
            text={
              items.length > 0
                ? '这个分类下还没有预订'
                : readonly
                  ? '这场行程还没有记下预订信息'
                  : '还没有记下机票、酒店或门票，点下面按钮加一条'
            }
          />
        </View>
      ) : (
        filteredItems.map((b) =>
          editingId === b.id && !readonly ? (
            <BookingForm
              key={b.id}
              tripId={tripId}
              familyId={familyId}
              defaultDate={defaultDate}
              booking={b}
              onDone={() => {
                setEditingId(null);
                q.reload();
              }}
              onCancel={() => setEditingId(null)}
            />
          ) : (
            <BookingCard
              key={b.id}
              booking={b}
              readonly={readonly}
              onEdit={() => setEditingId(b.id)}
              onDelete={() => handleDelete(b)}
            />
          ),
        )
      )}

      {/* 新增入口 */}
      {!readonly && (
        <>
          {mode === 'add' ? (
            <BookingForm
              tripId={tripId}
              familyId={familyId}
              defaultDate={defaultDate}
              onDone={() => {
                setMode('idle');
                q.reload();
              }}
              onCancel={() => setMode('idle')}
            />
          ) : (
            <View
              className="add-bar"
              onClick={() => {
                setEditingId(null);
                setMode('add');
              }}
            >
              <Icon name="plus" size={16} />
              <Text className="add-bar__text">记一条预订（机票 / 酒店 / 门票）</Text>
            </View>
          )}
        </>
      )}
    </>
  );
}

function BookingCard({
  booking,
  readonly,
  onEdit,
  onDelete,
}: {
  booking: Booking;
  readonly: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const typeMeta = BOOKING_TYPE_META[booking.type] ?? BOOKING_TYPE_META.OTHER;
  const statusLabel = BOOKING_STATUS_LABEL[booking.status] ?? '待确认';
  const timeText = formatBookingTime(booking.startAt, booking.endAt);
  const amountText = formatBookingAmount(booking.amount, booking.currency);

  return (
    <View className="card booking-card">
      <View className="booking-card__head">
        <View className="booking-card__badges">
          <View className="chip booking-card__type">
            <Icon name={typeMeta.icon} size={13} />
            <Text>{typeMeta.label}</Text>
          </View>
          <Text className={`booking-status booking-status--${booking.status}`}>{statusLabel}</Text>
        </View>
        {!readonly && (
          <View className="booking-card__ops">
            <View className="icon-btn" onClick={onEdit}>
              <Icon name="edit" size={14} />
            </View>
            <View className="icon-btn icon-btn--danger" onClick={onDelete}>
              <Icon name="trash" size={14} />
            </View>
          </View>
        )}
      </View>

      <Text className="booking-card__title">{booking.title}</Text>

      <View className="booking-card__rows">
        {booking.provider && (
          <View className="booking-row">
            <Text className="booking-row__label">商家</Text>
            <Text className="booking-row__val">{booking.provider}</Text>
          </View>
        )}
        {timeText !== '' && (
          <View className="booking-row">
            <Text className="booking-row__label">时间</Text>
            <Text className="booking-row__val">{timeText}</Text>
          </View>
        )}
        {amountText !== '' && (
          <View className="booking-row">
            <Text className="booking-row__label">金额</Text>
            <Text className="booking-row__val booking-row__val--amt">{amountText}</Text>
          </View>
        )}
        {booking.orderNo && (
          <View className="booking-row">
            <Text className="booking-row__label">订单号</Text>
            <Text className="booking-row__val booking-row__val--mono">{booking.orderNo}</Text>
            <View
              className="booking-copy-btn"
              onClick={() => void copyText(booking.orderNo!, '订单号已复制')}
            >
              <Icon name="copy" size={12} />
              <Text>复制</Text>
            </View>
          </View>
        )}
        {booking.orderLink && (
          <View className="booking-row">
            <Text className="booking-row__label">链接</Text>
            <Text className="booking-row__val booking-row__val--link">{booking.orderLink}</Text>
            <View
              className="booking-copy-btn"
              onClick={() => void copyText(booking.orderLink!, '订单链接已复制')}
            >
              <Icon name="link" size={12} />
              <Text>复制</Text>
            </View>
          </View>
        )}
        {booking.contact && (
          <View className="booking-row">
            <Text className="booking-row__label">联系</Text>
            <Text className="booking-row__val">{booking.contact}</Text>
            <View
              className="booking-copy-btn"
              onClick={() => void copyText(booking.contact!, '联系方式已复制')}
            >
              <Icon name="copy" size={12} />
              <Text>复制</Text>
            </View>
          </View>
        )}
        {booking.note && (
          <View className="booking-row booking-row--note">
            <Text className="booking-row__label">备注</Text>
            <Text className="booking-row__val">{booking.note}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

/** 新增 / 编辑预订表单 */
function BookingForm({
  tripId,
  familyId,
  defaultDate,
  booking,
  onDone,
  onCancel,
}: {
  tripId: string;
  familyId: string;
  defaultDate?: string;
  booking?: Booking;
  onDone: () => void;
  onCancel: () => void;
}) {
  const initStart = splitDateTime(booking?.startAt);
  const initEnd = splitDateTime(booking?.endAt);

  const [type, setType] = useState<BookingType>(booking?.type ?? 'HOTEL');
  const [status, setStatus] = useState<BookingStatus>(booking?.status ?? 'PENDING');
  const [title, setTitle] = useState(booking?.title ?? '');
  const [provider, setProvider] = useState(booking?.provider ?? '');
  const [orderNo, setOrderNo] = useState(booking?.orderNo ?? '');
  const [orderLink, setOrderLink] = useState(booking?.orderLink ?? '');
  const [contact, setContact] = useState(booking?.contact ?? '');
  const [startDate, setStartDate] = useState(initStart.date);
  const [startTime, setStartTime] = useState(initStart.time);
  const [endDate, setEndDate] = useState(initEnd.date);
  const [endTime, setEndTime] = useState(initEnd.time);
  const [amount, setAmount] = useState(toEditableAmount(booking?.amount));
  const [currency, setCurrency] = useState(booking?.currency ?? 'CNY');
  const [note, setNote] = useState(booking?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const fallbackDate =
    defaultDate && /^\d{4}-\d{2}-\d{2}$/.test(defaultDate) ? defaultDate : todayYmd();
  const currencyIdx = Math.max(
    0,
    CURRENCY_OPTIONS.findIndex((c) => c === currency),
  );

  const buildLocalDateTime = (d: string, t: string): string | undefined => {
    if (d === '') return undefined;
    return `${d}T${t !== '' ? t : '09:00'}`;
  };

  const submit = useCallback(async () => {
    const cleanTitle = title.trim();
    if (cleanTitle === '') {
      setErr('请填写预订名称');
      return;
    }
    const cleanAmt = amount.trim();
    if (cleanAmt !== '' && !/^\d+$/.test(cleanAmt)) {
      setErr('金额请填写整数，比如 580');
      return;
    }

    const cleanProvider = provider.trim();
    const cleanOrderNo = orderNo.trim();
    const cleanOrderLink = orderLink.trim();
    const cleanContact = contact.trim();
    const cleanNote = note.trim();
    const nextStartAt = buildLocalDateTime(startDate, startTime);
    const nextEndAt = buildLocalDateTime(endDate, endTime);

    setBusy(true);
    setErr('');
    try {
      if (booking) {
        const patch: BookingUpdateInput = {
          version: booking.version,
          title: cleanTitle,
          status,
          currency,
        };
        if (cleanProvider !== '') patch.provider = cleanProvider;
        else if (booking.provider !== undefined) patch.provider = null;

        if (cleanOrderNo !== '') patch.orderNo = cleanOrderNo;
        else if (booking.orderNo !== undefined) patch.orderNo = null;

        if (cleanOrderLink !== '') patch.orderLink = cleanOrderLink;
        else if (booking.orderLink !== undefined) patch.orderLink = null;

        if (cleanContact !== '') patch.contact = cleanContact;
        else if (booking.contact !== undefined) patch.contact = null;

        if (nextStartAt !== undefined) patch.startAt = nextStartAt;
        else if (booking.startAt !== undefined) patch.startAt = null;

        if (nextEndAt !== undefined) patch.endAt = nextEndAt;
        else if (booking.endAt !== undefined) patch.endAt = null;

        if (cleanAmt !== '') patch.amount = cleanAmt;

        if (cleanNote !== '') patch.note = cleanNote;
        else if (booking.note !== undefined) patch.note = null;

        await api.updateBooking(booking.id, patch);
        void Taro.showToast({ title: '预订已更新', icon: 'success' });
      } else {
        const payload: BookingCreateInput = {
          tripId,
          familyId,
          type,
          title: cleanTitle,
          currency,
          ...(cleanProvider !== '' ? { provider: cleanProvider } : {}),
          ...(cleanOrderNo !== '' ? { orderNo: cleanOrderNo } : {}),
          ...(cleanOrderLink !== '' ? { orderLink: cleanOrderLink } : {}),
          ...(cleanContact !== '' ? { contact: cleanContact } : {}),
          ...(nextStartAt !== undefined ? { startAt: nextStartAt } : {}),
          ...(nextEndAt !== undefined ? { endAt: nextEndAt } : {}),
          ...(cleanAmt !== '' ? { amount: cleanAmt } : {}),
          ...(cleanNote !== '' ? { note: cleanNote } : {}),
        };
        await api.createBooking(payload);
        void Taro.showToast({ title: '预订已记下', icon: 'success' });
      }
      onDone();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : '保存失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }, [
    title,
    amount,
    provider,
    orderNo,
    orderLink,
    contact,
    note,
    startDate,
    startTime,
    endDate,
    endTime,
    booking,
    status,
    currency,
    tripId,
    familyId,
    type,
    onDone,
  ]);

  return (
    <View className="card">
      <View className="card__head">
        <Text className="card__title">{booking ? '编辑预订' : '记一条预订'}</Text>
        <Text className="card__more" onClick={onCancel}>
          取消
        </Text>
      </View>

      <View className="field">
        <Text className="field__label">预订类型</Text>
        {booking ? (
          <View className="chip booking-card__type">
            <Icon name={BOOKING_TYPE_META[booking.type].icon} size={13} />
            <Text>{BOOKING_TYPE_META[booking.type].label}</Text>
          </View>
        ) : (
          <View className="filter-bar filter-bar--compact">
            {BOOKING_TYPE_ORDER.map((t) => (
              <Text
                key={t}
                className={`chip ${type === t ? 'chip--on' : 'chip--plain'}`}
                onClick={() => setType(t)}
              >
                {BOOKING_TYPE_META[t].label}
              </Text>
            ))}
          </View>
        )}
      </View>

      {booking && (
        <View className="field">
          <Text className="field__label">预订状态</Text>
          <View className="filter-bar filter-bar--compact">
            {BOOKING_STATUS_ORDER.map((s) => (
              <Text
                key={s}
                className={`chip ${status === s ? 'chip--on' : 'chip--plain'}`}
                onClick={() => setStatus(s)}
              >
                {BOOKING_STATUS_LABEL[s]}
              </Text>
            ))}
          </View>
        </View>
      )}

      <View className="field">
        <Text className="field__label">预订名称</Text>
        <Input
          className="input"
          value={title}
          maxlength={128}
          onInput={(e) => setTitle(e.detail.value)}
          placeholder="如：去程高铁 G87 次 / 南门亲子民宿"
        />
      </View>

      <View className="field">
        <Text className="field__label">商家或平台（选填）</Text>
        <Input
          className="input"
          value={provider}
          maxlength={128}
          onInput={(e) => setProvider(e.detail.value)}
          placeholder="如：12306、携程、东航"
        />
      </View>

      <View className="field">
        <Text className="field__label">订单号（选填）</Text>
        <Input
          className="input"
          value={orderNo}
          maxlength={128}
          onInput={(e) => setOrderNo(e.detail.value)}
          placeholder="记下来方便家人一起查"
        />
      </View>

      <View className="field">
        <Text className="field__label">联系方式（选填）</Text>
        <Input
          className="input"
          value={contact}
          maxlength={256}
          onInput={(e) => setContact(e.detail.value)}
          placeholder="如：房东电话、客服热线"
        />
      </View>

      <View className="field">
        <Text className="field__label">订单链接（选填）</Text>
        <Input
          className="input"
          value={orderLink}
          maxlength={1024}
          onInput={(e) => setOrderLink(e.detail.value)}
          placeholder="粘贴订单页面链接"
        />
      </View>

      <View className="field">
        <View className="row-between">
          <Text className="field__label">开始时间（选填）</Text>
          {startDate !== '' && (
            <Text
              className="card__more"
              onClick={() => {
                setStartDate('');
                setStartTime('');
              }}
            >
              清除
            </Text>
          )}
        </View>
        <View className="row-between" style={{ gap: 8 }}>
          <Picker
            mode="date"
            value={startDate !== '' ? startDate : fallbackDate}
            onChange={(e) => {
              setStartDate(String(e.detail.value));
              if (startTime === '') setStartTime('09:00');
            }}
          >
            <View className="picker-row" style={{ flex: 1 }}>
              <Text className={startDate === '' ? 'picker-row__val--empty' : 'picker-row__val'}>
                {startDate !== '' ? startDate : '选日期'}
              </Text>
            </View>
          </Picker>
          <Picker
            mode="time"
            value={startTime !== '' ? startTime : '09:00'}
            onChange={(e) => {
              if (startDate === '') setStartDate(fallbackDate);
              setStartTime(String(e.detail.value));
            }}
          >
            <View className="picker-row" style={{ minWidth: 92 }}>
              <Text className={startTime === '' ? 'picker-row__val--empty' : 'picker-row__val'}>
                {startTime !== '' ? startTime : '选时间'}
              </Text>
            </View>
          </Picker>
        </View>
      </View>

      <View className="field">
        <View className="row-between">
          <Text className="field__label">结束时间（选填）</Text>
          {endDate !== '' && (
            <Text
              className="card__more"
              onClick={() => {
                setEndDate('');
                setEndTime('');
              }}
            >
              清除
            </Text>
          )}
        </View>
        <View className="row-between" style={{ gap: 8 }}>
          <Picker
            mode="date"
            value={endDate !== '' ? endDate : startDate !== '' ? startDate : fallbackDate}
            onChange={(e) => {
              setEndDate(String(e.detail.value));
              if (endTime === '') setEndTime('12:00');
            }}
          >
            <View className="picker-row" style={{ flex: 1 }}>
              <Text className={endDate === '' ? 'picker-row__val--empty' : 'picker-row__val'}>
                {endDate !== '' ? endDate : '选日期'}
              </Text>
            </View>
          </Picker>
          <Picker
            mode="time"
            value={endTime !== '' ? endTime : '12:00'}
            onChange={(e) => {
              if (endDate === '') setEndDate(startDate !== '' ? startDate : fallbackDate);
              setEndTime(String(e.detail.value));
            }}
          >
            <View className="picker-row" style={{ minWidth: 92 }}>
              <Text className={endTime === '' ? 'picker-row__val--empty' : 'picker-row__val'}>
                {endTime !== '' ? endTime : '选时间'}
              </Text>
            </View>
          </Picker>
        </View>
      </View>

      <View className="row-between" style={{ gap: 10 }}>
        <View className="field" style={{ flex: 1 }}>
          <Text className="field__label">金额（选填）</Text>
          <Input
            className="input"
            type="number"
            value={amount}
            onInput={(e) => setAmount(e.detail.value)}
            placeholder="整数，如 580"
          />
        </View>
        <View className="field" style={{ minWidth: 120 }}>
          <Text className="field__label">币种</Text>
          <Picker
            mode="selector"
            range={CURRENCY_OPTIONS.map((c) => CURRENCY_LABEL[c] ?? c)}
            value={currencyIdx}
            onChange={(e) => {
              const idx = Number(e.detail.value);
              setCurrency(CURRENCY_OPTIONS[idx] ?? 'CNY');
            }}
          >
            <View className="picker-row">
              <Text className="picker-row__val">{currency}</Text>
            </View>
          </Picker>
        </View>
      </View>

      <View className="field">
        <Text className="field__label">备注（选填）</Text>
        <Textarea
          className="input"
          style={{ minHeight: 64 }}
          value={note}
          maxlength={2000}
          onInput={(e) => setNote(e.detail.value)}
          placeholder="如：退改规则、检票口或入住提醒"
        />
      </View>

      {err ? <Text className="form-error">{err}</Text> : null}

      <View
        className={`btn btn--block ${busy ? 'btn--busy' : ''}`}
        onClick={busy ? undefined : () => void submit()}
      >
        {busy ? '保存中…' : booking ? '保存修改' : '记下这条预订'}
      </View>
    </View>
  );
}
