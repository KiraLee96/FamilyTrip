/**
 * 穿搭（outfit 域）CRUD 与 HTTP 适配层信封映射 · 单元测试（E-07）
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

describe('outfit 域 CRUD · Mock 客户端', () => {
  it('支持按行程查询、新建、编辑（含 CAS 乐观锁）与删除穿搭', async () => {
    const api = createMockClient();

    // 种子行程 102 自带穿搭
    const initial = await api.listOutfits({ tripId: '102' });
    expect(initial.length).toBeGreaterThanOrEqual(2);
    expect(initial[0]?.items?.length).toBeGreaterThan(0);

    // 新建穿搭
    const created = await api.createOutfit({
      familyId: '10',
      tripId: '102',
      name: '第三天逛庙会',
      dayIndex: 3,
      note: '穿防风外套',
      itemIds: ['806', '807'],
    });
    expect(created.name).toBe('第三天逛庙会');
    expect(created.dayIndex).toBe(3);
    expect(created.dayLabel).toBe('第 3 天');
    expect(created.note).toBe('穿防风外套');
    expect(created.itemIds).toEqual(['806', '807']);
    expect(created.items?.map((it) => it.name)).toEqual(['防晒薄外套', '遮阳渔夫帽']);
    expect(created.version).toBe(0);

    // 编辑穿搭（改天数、衣物与备注）
    const updated = await api.updateOutfit(created.id, {
      version: created.version,
      name: '第三天庙会保暖装',
      dayIndex: 4,
      note: '',
      itemIds: ['808'],
    });
    expect(updated.name).toBe('第三天庙会保暖装');
    expect(updated.dayIndex).toBe(4);
    expect(updated.note).toBeUndefined();
    expect(updated.itemIds).toEqual(['808']);
    expect(updated.version).toBe(1);

    // 旧版本号触发 CAS 冲突
    await expect(
      api.updateOutfit(created.id, { version: 0, name: '过期修改' }),
    ).rejects.toBeInstanceOf(ApiError);

    // 清空天数标签
    const clearedDay = await api.updateOutfit(created.id, {
      version: updated.version,
      dayIndex: null,
      note: '随时可穿',
    });
    expect(clearedDay.dayIndex).toBeUndefined();
    expect(clearedDay.note).toBe('随时可穿');

    // 删除穿搭
    await api.deleteOutfit(created.id);
    const afterDelete = await api.listOutfits({ tripId: '102' });
    expect(afterDelete.some((o) => o.id === created.id)).toBe(false);
  });
});

describe('outfit 域 CRUD · HTTP 适配层信封映射', () => {
  beforeEach(() => {
    requestSpy.mockReset();
  });

  it('listOutfits 解析天数备注并按需通过详情接口补齐搭配物品明细', async () => {
    requestSpy
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            items: [
              {
                id: '11',
                familyId: '10',
                ownerId: '1',
                tripId: '101',
                name: '海边防晒装',
                note: '[第2天]\n紫外线强记得戴帽',
                version: 1,
                itemCount: 1,
              },
              {
                id: '12',
                familyId: '10',
                ownerId: '1',
                tripId: '101',
                name: '纯备注穿搭',
                note: '随便穿穿',
                version: 0,
                itemCount: 0,
              },
            ],
            meta: { total: 2 },
          },
        },
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            outfit: {
              id: '11',
              familyId: '10',
              ownerId: '1',
              tripId: '101',
              name: '海边防晒装',
              note: '[第2天]\n紫外线强记得戴帽',
              version: 1,
              items: [
                {
                  id: '806',
                  familyId: '10',
                  ownerId: '1',
                  name: '防晒薄外套',
                  quantity: 1,
                  version: 0,
                },
              ],
            },
          },
        },
      });

    const client = createHttpClient();
    const list = await client.listOutfits({ tripId: '101' });

    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect((requestSpy.mock.calls[0]![0] as { url: string }).url).toContain('/outfits?tripId=101');
    expect((requestSpy.mock.calls[1]![0] as { url: string }).url).toContain('/outfits/11');

    expect(list[0]).toMatchObject({
      id: '11',
      dayIndex: 2,
      dayLabel: '第 2 天',
      note: '紫外线强记得戴帽',
      itemIds: ['806'],
      itemCount: 1,
    });
    expect(list[0]?.items?.[0]?.name).toBe('防晒薄外套');

    expect(list[1]).toMatchObject({
      id: '12',
      note: '随便穿穿',
      itemIds: [],
      itemCount: 0,
    });
    expect(list[1]?.dayIndex).toBeUndefined();
  });

  it('createOutfit 将天数编入 note 发送且不发送未知字段', async () => {
    requestSpy.mockResolvedValueOnce({
      statusCode: 200,
      data: {
        code: 0,
        message: 'ok',
        data: {
          outfit: {
            id: '21',
            familyId: '10',
            ownerId: '1',
            tripId: '101',
            name: '高铁轻便装',
            note: '[第1天]\n车厢空调冷',
            version: 0,
            items: [
              {
                id: '806',
                familyId: '10',
                ownerId: '1',
                name: '防晒薄外套',
                quantity: 1,
                version: 0,
              },
            ],
          },
        },
      },
    });

    const client = createHttpClient();
    const created = await client.createOutfit({
      familyId: '10',
      tripId: '101',
      name: '高铁轻便装',
      dayIndex: 1,
      note: '车厢空调冷',
      itemIds: ['806'],
    });

    const req = requestSpy.mock.calls[0]![0] as { method: string; url: string; data: unknown };
    expect(req.method).toBe('POST');
    expect(req.url).toContain('/outfits');
    expect(req.data).toEqual({
      familyId: '10',
      tripId: '101',
      name: '高铁轻便装',
      note: '[第1天]\n车厢空调冷',
      itemIds: ['806'],
    });
    expect(created.dayIndex).toBe(1);
    expect(created.note).toBe('车厢空调冷');
    expect(created.itemIds).toEqual(['806']);
  });

  it('updateOutfit 与 deleteOutfit 对齐后端 PATCH / DELETE 契约', async () => {
    requestSpy
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            outfit: {
              id: '21',
              familyId: '10',
              ownerId: '1',
              tripId: '101',
              name: '高铁保暖装',
              note: null,
              version: 1,
              items: [],
            },
          },
        },
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: null,
        },
      });

    const client = createHttpClient();
    const updated = await client.updateOutfit('21', {
      version: 0,
      name: '高铁保暖装',
      dayIndex: null,
      note: null,
      itemIds: [],
    });

    const patchReq = requestSpy.mock.calls[0]![0] as { method: string; url: string; data: unknown };
    expect(patchReq.method).toBe('PATCH');
    expect(patchReq.url).toContain('/outfits/21');
    expect(patchReq.data).toEqual({
      version: 0,
      name: '高铁保暖装',
      note: null,
      itemIds: [],
    });
    expect(updated.version).toBe(1);
    expect(updated.dayIndex).toBeUndefined();

    await expect(client.deleteOutfit('21')).resolves.toBeUndefined();
    const delReq = requestSpy.mock.calls[1]![0] as { method: string; url: string };
    expect(delReq.method).toBe('DELETE');
    expect(delReq.url).toContain('/outfits/21');
  });
});
