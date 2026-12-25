/**
 * item 域 · 个人物品图片与 CRUD 单元测试（用例 E-11）
 * ============================================================================
 * 覆盖：
 *   1. 创建个人物品支持可选 photoUrl（有图落库、无图落 null）；
 *   2. list / detail 正确序列化返回 photoUrl；
 *   3. update 支持修改 photoUrl 与传 null 清空图片，并校验 CAS version；
 *   4. PRIVATE 域隔离：非本人/非代管成员不可见也不可改；
 *   5. MediaService（purpose='ITEM'）无需 tripId / familyId 即可预签名并登记拿到持久 URL。
 */

import { describe, expect, it } from 'vitest';

import { MemoryTableDriver } from '../../common/db/table-client.js';
import { AppError, ErrorCode } from '../../common/errors/error-code.js';
import { createDomainContext, type DomainContext } from '../domain-context.js';
import { MediaService } from '../media/media.service.js';
import { ItemService } from './item.service.js';

const USER = 1n;
const OTHER_USER = 2n;
const FAMILY = 10n;

interface Harness {
  driver: MemoryTableDriver;
  itemService: ItemService;
  mediaService: MediaService;
}

async function harness(): Promise<Harness> {
  const driver = new MemoryTableDriver();
  const ctx: DomainContext = createDomainContext({ reader: driver, runner: driver });
  const itemService = new ItemService({ ctx });
  const mediaService = new MediaService({
    ctx,
    mediaPublicBaseUrl: 'https://cdn.example.com/media-files',
  });

  await driver.insert('user', { id: USER, nickname: '妈妈', deletedAt: null });
  await driver.insert('user', { id: OTHER_USER, nickname: '爸爸', deletedAt: null });
  await driver.insert('family', {
    id: FAMILY,
    name: '我们家',
    ownerUserId: USER,
    status: 'ACTIVE',
    deletedAt: null,
  });
  await driver.insert('familyMember', {
    id: 100n,
    familyId: FAMILY,
    userId: USER,
    role: 'OWNER',
    displayName: '妈妈',
    isVirtual: false,
    managedBy: null,
    deletedAt: null,
  });
  await driver.insert('familyMember', {
    id: 101n,
    familyId: FAMILY,
    userId: OTHER_USER,
    role: 'ADULT',
    displayName: '爸爸',
    isVirtual: false,
    managedBy: null,
    deletedAt: null,
  });

  return { driver, itemService, mediaService };
}

describe('item 域 · 个人物品图片支持', () => {
  it('支持创建带 photoUrl 的个人物品，并在列表与详情中返回', async () => {
    const { itemService } = await harness();

    const withPhoto = await itemService.create(USER, {
      familyId: FAMILY,
      name: '防晒薄外套',
      category: '衣物',
      quantity: 1,
      note: '海边早晚穿',
      photoUrl: 'https://cdn.example.com/media-files/i/1/jacket.jpg',
    });

    expect(withPhoto['photoUrl']).toBe('https://cdn.example.com/media-files/i/1/jacket.jpg');
    expect(withPhoto['version']).toBe(1);

    const withoutPhoto = await itemService.create(USER, {
      familyId: FAMILY,
      name: '雨伞',
      quantity: 1,
    });
    expect(withoutPhoto['photoUrl']).toBeNull();

    const listed = await itemService.list(USER, { mineOnly: true });
    expect(listed.items).toHaveLength(2);
    const jacket = listed.items.find((it) => it['name'] === '防晒薄外套');
    expect(jacket?.['photoUrl']).toBe('https://cdn.example.com/media-files/i/1/jacket.jpg');

    const detail = await itemService.detail(USER, BigInt(String(withPhoto['id'])));
    expect(detail['photoUrl']).toBe('https://cdn.example.com/media-files/i/1/jacket.jpg');
  });

  it('支持更新 photoUrl、传 null 清空图片及 CAS 版本冲突拦截', async () => {
    const { itemService } = await harness();

    const created = await itemService.create(USER, {
      familyId: FAMILY,
      name: '折叠墨镜',
      category: '洗护',
      quantity: 1,
    });
    const id = BigInt(String(created['id']));

    const added = await itemService.update(USER, id, {
      version: Number(created['version']),
      photoUrl: 'https://cdn.example.com/media-files/i/1/sunglass.jpg',
    });
    expect(added['photoUrl']).toBe('https://cdn.example.com/media-files/i/1/sunglass.jpg');
    expect(added['version']).toBe(2);

    // 过期 version 触发冲突
    await expect(
      itemService.update(USER, id, {
        version: 1,
        photoUrl: 'https://cdn.example.com/media-files/i/1/stale.jpg',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VERSION_CONFLICT });

    // 传 null 清空图片
    const cleared = await itemService.update(USER, id, {
      version: Number(added['version']),
      photoUrl: null,
    });
    expect(cleared['photoUrl']).toBeNull();
    expect(cleared['version']).toBe(3);
  });

  it('同家庭其他成员无法查看或修改他人个人物品图片（PRIVATE 短路）', async () => {
    const { itemService } = await harness();
    const created = await itemService.create(USER, {
      familyId: FAMILY,
      name: '私人证件包',
      quantity: 1,
      photoUrl: 'https://cdn.example.com/media-files/i/1/bag.jpg',
    });
    const id = BigInt(String(created['id']));

    const otherList = await itemService.list(OTHER_USER, { mineOnly: true });
    expect(otherList.items).toHaveLength(0);

    await expect(itemService.detail(OTHER_USER, id)).rejects.toBeInstanceOf(AppError);
    await expect(
      itemService.update(OTHER_USER, id, { version: 1, photoUrl: null }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('MediaService purpose=ITEM 无需 tripId 和 familyId 即可完成预签名与登记并拿到持久 URL', async () => {
    const { mediaService } = await harness();

    const presign = await mediaService.presign(USER, {
      purpose: 'ITEM',
      fileName: 'coat.png',
      mimeType: 'image/png',
      byteSize: '4096',
    });
    expect(presign.fileKey.startsWith(`i/${USER.toString()}/`)).toBe(true);

    const asset = await mediaService.confirm(USER, {
      purpose: 'ITEM',
      fileKey: presign.fileKey,
      mimeType: 'image/png',
      byteSize: '4096',
      compressed: true,
      exifStripped: false,
      hadGps: false,
      storageClass: 'STANDARD',
    });

    expect(asset['familyId']).toBeNull();
    expect(asset['tripId']).toBeNull();
    expect(String(asset['url'])).toBe(`https://cdn.example.com/media-files/${presign.fileKey}`);

    // 物品照片不会混入家庭相册与回忆墙
    const mediaList = await mediaService.list(USER, { familyId: FAMILY });
    expect(mediaList.items).toHaveLength(0);
    const memories = await mediaService.listPhotoMemories(USER, { familyId: FAMILY });
    expect(memories.items).toHaveLength(0);
  });
});
