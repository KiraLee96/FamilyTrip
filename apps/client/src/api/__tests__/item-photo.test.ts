/**
 * 个人物品库（item 域）图片支持 · Mock 与 HTTP 适配层单元测试（用例 E-11）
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

describe('个人物品库 photoUrl · Mock 客户端', () => {
  it('createItem / updateItem 支持带 photoUrl 创建、更换与传 null 清空，ITEM 上传不入家庭相册', async () => {
    const api = createMockClient();

    const presign = await api.presignUpload({
      fileName: 'coat.jpg',
      mimeType: 'image/jpeg',
      byteSize: 2048,
      purpose: 'ITEM',
    });
    expect(presign.fileKey.startsWith('i/')).toBe(true);

    const asset = await api.confirmMediaAsset({
      fileKey: presign.fileKey,
      mimeType: 'image/jpeg',
      byteSize: 2048,
      purpose: 'ITEM',
    });
    expect(asset.familyId).toBeNull();
    expect(asset.tripId).toBeNull();

    const created = await api.createItem({
      familyId: '10',
      name: '防风冲锋衣',
      category: '衣物',
      quantity: 1,
      photoUrl: 'wxfile://temp/coat.jpg',
    });
    expect(created.photoUrl).toBe('wxfile://temp/coat.jpg');

    const listed = await api.listItems({ mineOnly: true });
    expect(listed.find((it) => it.id === created.id)?.photoUrl).toBe('wxfile://temp/coat.jpg');

    const updated = await api.updateItem(created.id, {
      version: created.version,
      photoUrl: 'wxfile://temp/coat-v2.jpg',
    });
    expect(updated.photoUrl).toBe('wxfile://temp/coat-v2.jpg');

    const cleared = await api.updateItem(created.id, {
      version: updated.version,
      photoUrl: null,
    });
    expect(cleared.photoUrl).toBeUndefined();
  });
});

describe('个人物品库 photoUrl · HTTP 适配层映射与透传', () => {
  beforeEach(() => {
    requestSpy.mockReset();
  });

  it('listItems / createItem / updateItem 完整映射并透传 photoUrl（含 null 清空）', async () => {
    requestSpy
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            items: [
              {
                id: '810',
                familyId: '10',
                name: '登山杖',
                category: '其他',
                quantity: 2,
                photoUrl: 'https://cdn.example.com/i/1/pole.jpg',
                version: 1,
              },
              {
                id: '811',
                familyId: '10',
                name: '雨衣',
                quantity: 1,
                photoUrl: null,
                version: 1,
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
            item: {
              id: '812',
              familyId: '10',
              name: '相机包',
              category: '电子',
              quantity: 1,
              photoUrl: 'https://cdn.example.com/i/1/bag.jpg',
              version: 1,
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
            item: {
              id: '812',
              familyId: '10',
              name: '相机包',
              category: '电子',
              quantity: 1,
              photoUrl: null,
              version: 2,
            },
          },
        },
      });

    const client = createHttpClient();
    const list = await client.listItems({ mineOnly: true });
    expect(list[0]?.photoUrl).toBe('https://cdn.example.com/i/1/pole.jpg');
    expect(list[1]?.photoUrl).toBeUndefined();

    const created = await client.createItem({
      familyId: '10',
      name: '相机包',
      category: '电子',
      quantity: 1,
      photoUrl: 'https://cdn.example.com/i/1/bag.jpg',
    });
    const postReq = requestSpy.mock.calls[1]![0] as { method: string; url: string; data: unknown };
    expect(postReq.method).toBe('POST');
    expect(postReq.url).toContain('/items');
    expect(postReq.data).toEqual({
      familyId: '10',
      name: '相机包',
      category: '电子',
      quantity: 1,
      photoUrl: 'https://cdn.example.com/i/1/bag.jpg',
    });
    expect(created.photoUrl).toBe('https://cdn.example.com/i/1/bag.jpg');

    const cleared = await client.updateItem('812', {
      version: 1,
      photoUrl: null,
    });
    const patchReq = requestSpy.mock.calls[2]![0] as { method: string; url: string; data: unknown };
    expect(patchReq.method).toBe('PATCH');
    expect(patchReq.url).toContain('/items/812');
    expect(patchReq.data).toEqual({ version: 1, photoUrl: null });
    expect(cleared.photoUrl).toBeUndefined();
    expect(cleared.version).toBe(2);
  });

  it('presignUpload / confirmMediaAsset 在 purpose=ITEM 时无需拉取 familyId 也不传 tripId', async () => {
    requestSpy
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            uploadUrl: 'https://upload.example.com/i/1/coat.jpg',
            expiresIn: 900,
            fileKey: 'i/1/coat.jpg',
          },
        },
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            asset: {
              id: '901',
              familyId: null,
              tripId: null,
              ownerId: '1',
              fileKey: 'i/1/coat.jpg',
              url: 'https://cdn.example.com/media-files/i/1/coat.jpg',
              mimeType: 'image/jpeg',
              byteSize: '2048',
              compressed: true,
              exifStripped: false,
              hadGps: false,
              storageClass: 'STANDARD',
              width: null,
              height: null,
              createdAt: '2026-12-25T00:00:00.000Z',
              updatedAt: '2026-12-25T00:00:00.000Z',
            },
          },
        },
      });

    const client = createHttpClient();
    const presign = await client.presignUpload({
      fileName: 'coat.jpg',
      mimeType: 'image/jpeg',
      byteSize: 2048,
      purpose: 'ITEM',
    });
    expect(presign.fileKey).toBe('i/1/coat.jpg');

    const asset = await client.confirmMediaAsset({
      fileKey: presign.fileKey,
      mimeType: 'image/jpeg',
      byteSize: 2048,
      purpose: 'ITEM',
    });
    expect(asset.url).toBe('https://cdn.example.com/media-files/i/1/coat.jpg');

    // 只发了 /media/presign 和 /media/confirm 两次请求，没有先打 /families
    expect(requestSpy).toHaveBeenCalledTimes(2);
    const presignReq = requestSpy.mock.calls[0]![0] as {
      url: string;
      data: Record<string, unknown>;
    };
    const confirmReq = requestSpy.mock.calls[1]![0] as {
      url: string;
      data: Record<string, unknown>;
    };
    expect(presignReq.url).toContain('/media/presign');
    expect(presignReq.data['familyId']).toBeUndefined();
    expect(presignReq.data['tripId']).toBeUndefined();
    expect(confirmReq.url).toContain('/media/confirm');
    expect(confirmReq.data['familyId']).toBeUndefined();
    expect(confirmReq.data['tripId']).toBeUndefined();
  });
});
