/**
 * 「一次录入多条安排」的草稿模型与纯函数
 * ============================================================================
 * 反馈原话：「每添加一条都要重新打开新卡片」。
 * 现在添加安排卡片内可以先把几条安排暂存成草稿，最后只点一次保存，
 * 由这里统一负责「草稿 → 新增接口入参」的清洗，组件只做状态与渲染。
 *
 * 🔴 批量不是新契约：仍然逐条走既有的 POST /itineraries。
 *    好处是不改后端、不改数据模型，单条与批量的字段口径完全一致。
 */

import type { ItineraryBlock, ItineraryCreateInput, TransportMode } from '../api/types';

/** 表单里一条安排的原始草稿（尚未提交；空串表示用户没填） */
export interface ItineraryDraft {
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm */
  time: string;
  /** HH:mm；空串表示未设置结束时间 */
  endTime: string;
  location: string;
  note: string;
  transport: TransportMode | '';
  lat?: number;
  lng?: number;
  blocks: ItineraryBlock[];
}

/**
 * 单次最多暂存多少条。
 * 保存是串行请求，条数过多既慢又容易在失败时让用户难以判断进度；
 * 20 条足够覆盖「把一天的安排一次录完」的真实场景。
 */
export const MAX_BATCH_SLOTS = 20;

/**
 * 提交前的正文块清洗：丢空块、裁首尾空白。
 * 服务端仍会独立校验（不信任客户端）；这里先清洗是为了给出即时、可预期的结果。
 */
export function cleanItineraryBlocks(blocks: ItineraryBlock[]): ItineraryBlock[] {
  const out: ItineraryBlock[] = [];
  for (const b of blocks) {
    if (b.type === 'image') {
      if (b.assetId === undefined) continue;
      const caption = (b.caption ?? '').trim();
      out.push({
        type: 'image',
        assetId: b.assetId,
        ...(caption !== '' ? { caption } : {}),
      });
    } else if (b.type === 'link') {
      const text = b.text.trim();
      const url = b.url.trim();
      if (text === '' || url === '') continue;
      out.push({ type: 'link', text, url });
    } else {
      const text = b.text.trim();
      if (text === '') continue;
      out.push({ type: b.type, text });
    }
  }
  return out;
}

/**
 * 草稿 → POST /itineraries 入参。
 * 空字符串字段不下发（与单条新增的口径一致），避免把空地点/空备注写进库里。
 */
export function draftToCreateInput(
  draft: ItineraryDraft,
  tripId: string,
  familyId: string,
): ItineraryCreateInput {
  const startAt = `${draft.date}T${draft.time}`;
  const endAt = draft.endTime === '' ? '' : `${draft.date}T${draft.endTime}`;
  const location = draft.location.trim();
  const note = draft.note.trim();
  const blocks = cleanItineraryBlocks(draft.blocks);

  return {
    tripId,
    familyId,
    title: draft.title.trim(),
    startAt,
    ...(endAt !== '' ? { endAt } : {}),
    ...(location !== '' ? { location } : {}),
    ...(note !== '' ? { note } : {}),
    ...(blocks.length > 0 ? { blocks } : {}),
    ...(draft.lat !== undefined ? { lat: draft.lat } : {}),
    ...(draft.lng !== undefined ? { lng: draft.lng } : {}),
    ...(draft.transport !== '' ? { transport: draft.transport } : {}),
  };
}

/**
 * 暂存一条后，下一条的默认日期与开始时间。
 * 有结束时间就紧接结束时间（09:00-10:00 → 下一条 10:00），否则沿用开始时间让用户自己改；
 * 日期默认沿用上一条，跨天由用户自己切。
 */
export function nextSlotDefaults(draft: Pick<ItineraryDraft, 'date' | 'time' | 'endTime'>): {
  date: string;
  time: string;
} {
  return {
    date: draft.date,
    time: draft.endTime !== '' ? draft.endTime : draft.time,
  };
}

/** 待保存列表里的一行摘要：MM-DD HH:mm-HH:mm（没有结束时间只写开始） */
export function draftTimeText(draft: Pick<ItineraryDraft, 'date' | 'time' | 'endTime'>): string {
  const monthDay = draft.date.length >= 10 ? draft.date.slice(5) : draft.date;
  const clock = draft.endTime !== '' ? `${draft.time}-${draft.endTime}` : draft.time;
  return `${monthDay} ${clock}`;
}
