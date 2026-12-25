/**
 * 心愿池编辑、状态流转（DONE / ARCHIVED / OPEN）与标签录入 · 单元测试（B-07 / B-08）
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

import { createHttpClient } from '../http';
import { createMockClient } from '../mock';

describe('心愿池编辑、标签与状态流转 · Mock 客户端', () => {
  it('B-07：createWish 带标签创建，并通过 updateWish 修改标题、说明与标签', async () => {
    const api = createMockClient();

    const created = await api.createWish({
      familyId: '10',
      title: '带孩子看海',
      description: '挑个温暖的周末',
      tags: ['海边', '亲子'],
    });
    expect(created.title).toBe('带孩子看海');
    expect(created.note).toBe('挑个温暖的周末');
    expect(created.tags).toEqual(['海边', '亲子']);

    const edited = await api.updateWish(created.id, {
      title: '带全家看海吃海鲜',
      note: '住海边民宿两晚',
      tags: ['海边', '美食', '长假'],
    });
    expect(edited.title).toBe('带全家看海吃海鲜');
    expect(edited.note).toBe('住海边民宿两晚');
    expect(edited.tags).toEqual(['海边', '美食', '长假']);

    // 清空说明与标签
    const cleared = await api.updateWish(created.id, {
      title: '带全家看海吃海鲜',
      note: '',
      tags: [],
    });
    expect(cleared.note).toBeUndefined();
    expect(cleared.tags).toBeUndefined();
  });

  it('B-08：状态流转 OPEN → DONE → ARCHIVED → OPEN，且 DONE 心愿不受关联行程删除影响', async () => {
    const api = createMockClient();
    const trip = await api.createTrip({ familyId: '10', title: '厦门亲子游' });
    const wish = await api.createWish({ familyId: '10', title: '坐轮渡去鼓浪屿' });

    await api.linkWishTrip(wish.id, trip.id);

    // 标为已实现
    const done = await api.updateWish(wish.id, { status: 'DONE' });
    expect(done.status).toBe('DONE');

    // 删除行程后，DONE 状态保持不变（不退回 OPEN）
    await api.deleteTrip(trip.id);
    const afterDeleteTrip = (await api.listWishes('10')).find((w) => w.id === wish.id);
    expect(afterDeleteTrip?.status).toBe('DONE');

    // 归档（暂不去）
    const archived = await api.updateWish(wish.id, { status: 'ARCHIVED' });
    expect(archived.status).toBe('ARCHIVED');

    // 重新放回心愿池
    const restored = await api.updateWish(wish.id, { status: 'OPEN' });
    expect(restored.status).toBe('OPEN');
  });
});

describe('心愿池编辑、标签与状态流转 · HTTP 适配层信封映射', () => {
  beforeEach(() => {
    requestSpy.mockReset();
  });

  it('listWishes 正确映射后端四态 WANT/PLANNED/DONE/DROPPED 与 description 内嵌标签', async () => {
    requestSpy.mockResolvedValueOnce({
      statusCode: 200,
      data: {
        code: 0,
        message: 'ok',
        data: {
          items: [
            {
              id: '1',
              familyId: '10',
              title: '心愿一',
              description: '带上相机\n[标签：海边、亲子]',
              voteCount: 2,
              votedByMe: true,
              status: 'WANT',
            },
            {
              id: '2',
              familyId: '10',
              title: '心愿二',
              description: null,
              voteCount: 3,
              votedByMe: false,
              status: 'PLANNED',
            },
            {
              id: '3',
              familyId: '10',
              title: '心愿三',
              description: '[标签：美食]',
              voteCount: 5,
              votedByMe: true,
              status: 'DONE',
            },
            {
              id: '4',
              familyId: '10',
              title: '心愿四',
              description: '以后再说',
              voteCount: 0,
              votedByMe: false,
              status: 'DROPPED',
            },
          ],
        },
      },
    });

    const client = createHttpClient();
    const list = await client.listWishes('10');

    expect(list.map((w) => w.status)).toEqual(['OPEN', 'ADOPTED', 'DONE', 'ARCHIVED']);
    expect(list[0]?.note).toBe('带上相机');
    expect(list[0]?.tags).toEqual(['海边', '亲子']);
    expect(list[2]?.note).toBeUndefined();
    expect(list[2]?.tags).toEqual(['美食']);
    expect(list[3]?.note).toBe('以后再说');
    expect(list[3]?.tags).toBeUndefined();
  });

  it('createWish 带标签时将标签编码进 description 发送给后端（不发送未知字段）', async () => {
    requestSpy.mockResolvedValueOnce({
      statusCode: 200,
      data: {
        code: 0,
        message: 'ok',
        data: {
          wish: {
            id: '99',
            familyId: '10',
            title: '逛古城',
            description: '慢慢走\n[标签：城市漫步、美食]',
            voteCount: 0,
            votedByMe: false,
            status: 'WANT',
          },
        },
      },
    });

    const client = createHttpClient();
    const created = await client.createWish({
      familyId: '10',
      title: '逛古城',
      description: '慢慢走',
      tags: ['城市漫步', '美食'],
    });

    const [req] = requestSpy.mock.calls[0] as [{ method: string; url: string; data: unknown }];
    expect(req.method).toBe('POST');
    expect(req.url).toContain('/wishes');
    expect(req.data).toEqual({
      familyId: '10',
      title: '逛古城',
      description: '慢慢走\n[标签：城市漫步、美食]',
    });
    expect(created.note).toBe('慢慢走');
    expect(created.tags).toEqual(['城市漫步', '美食']);
  });

  it('updateWish 正确映射 DONE/ARCHIVED/OPEN 状态并支持清空 description', async () => {
    requestSpy
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            wish: {
              id: '1',
              familyId: '10',
              title: '心愿一',
              description: null,
              voteCount: 2,
              votedByMe: true,
              status: 'DONE',
            },
          },
        },
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            wish: {
              id: '1',
              familyId: '10',
              title: '心愿一',
              description: null,
              voteCount: 2,
              votedByMe: true,
              status: 'DROPPED',
            },
          },
        },
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            wish: {
              id: '1',
              familyId: '10',
              title: '心愿一',
              description: null,
              voteCount: 2,
              votedByMe: true,
              status: 'WANT',
            },
          },
        },
      });

    const client = createHttpClient();

    const r1 = await client.updateWish('1', { status: 'DONE', note: '', tags: [] });
    expect((requestSpy.mock.calls[0]![0] as { data: unknown }).data).toEqual({
      description: null,
      status: 'DONE',
    });
    expect(r1.status).toBe('DONE');

    const r2 = await client.updateWish('1', { status: 'ARCHIVED' });
    expect((requestSpy.mock.calls[1]![0] as { data: unknown }).data).toEqual({
      status: 'DROPPED',
    });
    expect(r2.status).toBe('ARCHIVED');

    const r3 = await client.updateWish('1', { status: 'OPEN' });
    expect((requestSpy.mock.calls[2]![0] as { data: unknown }).data).toEqual({
      status: 'WANT',
    });
    expect(r3.status).toBe('OPEN');
  });
});
