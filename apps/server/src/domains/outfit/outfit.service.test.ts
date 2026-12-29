/**
 * outfit 域 · 个人穿搭 CRUD 与表结构对齐单元测试
 * ============================================================================
 * 覆盖：
 *   1. create：创建穿搭并关联同 owner 物品，落库 outfit 不含 version，outfitItem 不含 deletedAt/updatedAt，返回含 version: 0；
 *   2. list：按 owner 过滤与分页，空切片跳过 outfitItem 查询，非空时返回 itemCount 与 version: 0，查询 outfitItem 不带 deletedAt；
 *   3. detail：返回按 sort 排序的明细与 version: 0，查询 outfitItem 不带 deletedAt；
 *   4. update：更新基础字段与 itemIds 全量物理替换（deleteMany + insert），不读写 outfit.version；
 *   5. remove：软删 outfit 并物理删除 outfitItem 关联记录；
 *   6. 跨 owner 物品隔离：引用他人 itemId 抛 NOT_FOUND 且事务回滚；
 *   7. schema 校验：note 上限收紧至 256，updateOutfitSchema 兼容 version: 0。
 */

import { describe, expect, it } from 'vitest';

import {
  MemoryTableDriver,
  type DriverTxRunner,
  type FindManyOptions,
  type Row,
  type TableDriver,
  type Where,
} from '../../common/db/table-client.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { createDomainContext } from '../domain-context.js';
import { createOutfitSchema, updateOutfitSchema } from './outfit.schema.js';
import { OutfitService } from './outfit.service.js';

const USER = 1n;
const OTHER_USER = 2n;
const FAMILY = 10n;
const TRIP = 20n;

interface SpyCall {
  op: 'insert' | 'update' | 'deleteMany' | 'findUnique' | 'findMany' | 'count';
  model: string;
  where?: Where;
  data?: Row;
}

/**
 * 包装 MemoryTableDriver 以记录所有表驱动调用参数，
 * 用于断言不读写 schema 中不存在的列（outfit.version、outfitItem.deletedAt/updatedAt）。
 */
function createSpyDriver(inner: MemoryTableDriver): {
  driver: TableDriver & DriverTxRunner;
  calls: SpyCall[];
} {
  const calls: SpyCall[] = [];

  const wrap = (d: TableDriver): TableDriver => ({
    dbNow: () => d.dbNow(),
    insert: (model, data) => {
      calls.push({ op: 'insert', model, data: { ...data } });
      return d.insert(model, data);
    },
    update: (model, where, data) => {
      calls.push({ op: 'update', model, where: { ...where }, data: { ...data } });
      return d.update(model, where, data);
    },
    deleteMany: (model, where) => {
      calls.push({ op: 'deleteMany', model, where: { ...where } });
      return d.deleteMany(model, where);
    },
    findUnique: (model, where) => {
      calls.push({ op: 'findUnique', model, where: { ...where } });
      return d.findUnique(model, where);
    },
    findMany: (model, options?: FindManyOptions) => {
      calls.push({
        op: 'findMany',
        model,
        where: options?.where ? { ...options.where } : undefined,
      });
      return d.findMany(model, options);
    },
    count: (model, where) => {
      calls.push({ op: 'count', model, where: where ? { ...where } : undefined });
      return d.count(model, where);
    },
    dump: (model) => (d.dump ? d.dump(model) : []),
  });

  const wrappedRoot = wrap(inner);
  const runner: TableDriver & DriverTxRunner = {
    ...wrappedRoot,
    run: <T>(body: (tx: TableDriver) => Promise<T>) =>
      inner.run((txDriver) => body(wrap(txDriver))),
  };

  return { driver: runner, calls };
}

interface Harness {
  memory: MemoryTableDriver;
  calls: SpyCall[];
  service: OutfitService;
}

async function setupHarness(): Promise<Harness> {
  const memory = new MemoryTableDriver({ freezeAt: new Date('2026-10-10T10:00:00.000Z') });
  const { driver, calls } = createSpyDriver(memory);
  const ctx = createDomainContext({ reader: driver, runner: driver });
  const service = new OutfitService({ ctx });

  const now = await memory.dbNow();
  await memory.insert('user', { id: USER, nickname: '妈妈', deletedAt: null });
  await memory.insert('user', { id: OTHER_USER, nickname: '爸爸', deletedAt: null });
  await memory.insert('family', {
    id: FAMILY,
    name: '我们家',
    ownerUserId: USER,
    status: 'ACTIVE',
    deletedAt: null,
  });
  await memory.insert('familyMember', {
    id: 100n,
    familyId: FAMILY,
    userId: USER,
    role: 'OWNER',
    displayName: '妈妈',
    isVirtual: false,
    managedBy: null,
    deletedAt: null,
  });
  await memory.insert('familyMember', {
    id: 101n,
    familyId: FAMILY,
    userId: OTHER_USER,
    role: 'ADULT',
    displayName: '爸爸',
    isVirtual: false,
    managedBy: null,
    deletedAt: null,
  });

  // 本人两件物品 + 他人一件物品
  await memory.insert('item', {
    id: 1001n,
    familyId: FAMILY,
    ownerId: USER,
    name: '白色防晒衫',
    category: '上衣',
    quantity: 1,
    version: 1,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  await memory.insert('item', {
    id: 1002n,
    familyId: FAMILY,
    ownerId: USER,
    name: '米色阔腿裤',
    category: '下装',
    quantity: 1,
    version: 1,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  await memory.insert('item', {
    id: 2001n,
    familyId: FAMILY,
    ownerId: OTHER_USER,
    name: '男士冲锋衣',
    category: '外套',
    quantity: 1,
    version: 1,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });

  return { memory, calls, service };
}

describe('outfit 域 · Schema 对齐', () => {
  it('note 最大长度限制为 256 字符（与 VarChar(256) 对齐）', () => {
    const ok = createOutfitSchema.safeParse({
      familyId: '10',
      name: '海边 Day1',
      note: 'a'.repeat(256),
    });
    expect(ok.success).toBe(true);

    const tooLong = createOutfitSchema.safeParse({
      familyId: '10',
      name: '海边 Day1',
      note: 'a'.repeat(257),
    });
    expect(tooLong.success).toBe(false);

    const updateTooLong = updateOutfitSchema.safeParse({
      version: 0,
      note: 'a'.repeat(257),
    });
    expect(updateTooLong.success).toBe(false);
  });

  it('updateOutfitSchema 兼容 version: 0 与缺省 version，但拒绝空更新', () => {
    expect(updateOutfitSchema.parse({ version: 0, name: '新穿搭' })).toEqual({
      version: 0,
      name: '新穿搭',
    });
    expect(updateOutfitSchema.parse({ name: '新穿搭' })).toEqual({
      version: 0,
      name: '新穿搭',
    });
    expect(updateOutfitSchema.safeParse({ version: 0 }).success).toBe(false);
  });
});

describe('outfit 域 · OutfitService CRUD 与表结构对齐', () => {
  it('create 写入 outfit 不含 version、写入 outfitItem 不含 deletedAt/updatedAt，且返回 version: 0', async () => {
    const { memory, calls, service } = await setupHarness();

    const created = await service.create(USER, {
      familyId: FAMILY,
      tripId: TRIP,
      name: 'Day1 海边穿搭',
      note: '早晚微凉带外套',
      itemIds: ['1002', '1001'],
    });

    expect(created['name']).toBe('Day1 海边穿搭');
    expect(created['version']).toBe(0);
    expect(created['tripId']).toBe(TRIP.toString());
    expect((created['items'] as Array<Record<string, unknown>>).map((i) => i['id'])).toEqual([
      '1002',
      '1001',
    ]);

    // 验证物理落库字段与查询参数
    const outfitInserts = calls.filter((c) => c.op === 'insert' && c.model === 'outfit');
    expect(outfitInserts).toHaveLength(1);
    expect('version' in outfitInserts[0]!.data!).toBe(false);

    const itemInserts = calls.filter((c) => c.op === 'insert' && c.model === 'outfitItem');
    expect(itemInserts).toHaveLength(2);
    for (const call of itemInserts) {
      expect('deletedAt' in call.data!).toBe(false);
      expect('updatedAt' in call.data!).toBe(false);
      expect(Object.keys(call.data!).sort()).toEqual([
        'createdAt',
        'id',
        'itemId',
        'outfitId',
        'sort',
      ]);
    }

    const savedOutfits = memory.dump('outfit');
    expect(savedOutfits).toHaveLength(1);
    expect('version' in savedOutfits[0]!).toBe(false);
  });

  it('list 在空列表时跳过 outfitItem 查询；非空时按 outfitId 数组查询且不传 deletedAt', async () => {
    const { calls, service } = await setupHarness();

    const empty = await service.list(USER, { mineOnly: true });
    expect(empty.items).toEqual([]);
    expect(calls.some((c) => c.op === 'findMany' && c.model === 'outfitItem')).toBe(false);

    await service.create(USER, {
      familyId: FAMILY,
      name: 'Day1',
      itemIds: ['1001', '1002'],
    });
    await service.create(USER, {
      familyId: FAMILY,
      name: 'Day2',
      itemIds: ['1001'],
    });

    calls.length = 0;
    const listed = await service.list(USER, { familyId: FAMILY, mineOnly: true });
    expect(listed.items).toHaveLength(2);
    for (const row of listed.items) {
      expect(row['version']).toBe(0);
    }
    const countsByName = Object.fromEntries(listed.items.map((r) => [r['name'], r['itemCount']]));
    expect(countsByName).toEqual({ Day1: 2, Day2: 1 });

    const outfitQueries = calls.filter((c) => c.op === 'findMany' && c.model === 'outfit');
    expect(outfitQueries).toHaveLength(1);
    expect(outfitQueries[0]!.where).toEqual({ ownerId: [USER], deletedAt: null });

    const outfitItemQueries = calls.filter((c) => c.op === 'findMany' && c.model === 'outfitItem');
    expect(outfitItemQueries).toHaveLength(1);
    expect('deletedAt' in (outfitItemQueries[0]!.where ?? {})).toBe(false);
    expect(Array.isArray(outfitItemQueries[0]!.where?.['outfitId'])).toBe(true);
  });

  it('detail 返回排序后的明细与 version: 0，查询 outfitItem 不带 deletedAt', async () => {
    const { calls, service } = await setupHarness();
    const created = await service.create(USER, {
      familyId: FAMILY,
      name: '爬山穿搭',
      itemIds: ['1002', '1001'],
    });

    calls.length = 0;
    const detail = await service.detail(USER, BigInt(String(created['id'])));
    expect(detail['version']).toBe(0);
    expect((detail['items'] as Array<Record<string, unknown>>).map((i) => i['name'])).toEqual([
      '米色阔腿裤',
      '白色防晒衫',
    ]);

    const outfitItemQueries = calls.filter((c) => c.op === 'findMany' && c.model === 'outfitItem');
    expect(outfitItemQueries).toHaveLength(1);
    expect('deletedAt' in (outfitItemQueries[0]!.where ?? {})).toBe(false);
  });

  it('update 全量替换 itemIds 时物理删除旧关联再插入新关联，且不读写 outfit.version', async () => {
    const { memory, calls, service } = await setupHarness();
    const created = await service.create(USER, {
      familyId: FAMILY,
      name: '旧名称',
      note: '旧备注',
      itemIds: ['1001', '1002'],
    });
    const outfitId = BigInt(String(created['id']));

    calls.length = 0;
    const updated = await service.update(USER, outfitId, {
      version: 0,
      name: '新名称',
      note: null,
      tripId: TRIP.toString(),
      itemIds: ['1002'],
    });

    expect(updated['name']).toBe('新名称');
    expect(updated['note']).toBeNull();
    expect(updated['tripId']).toBe(TRIP.toString());
    expect(updated['version']).toBe(0);
    expect((updated['items'] as Array<Record<string, unknown>>).map((i) => i['id'])).toEqual([
      '1002',
    ]);

    // 断言未读写 outfit.version
    const outfitUpdates = calls.filter((c) => c.op === 'update' && c.model === 'outfit');
    expect(outfitUpdates).toHaveLength(1);
    expect('version' in (outfitUpdates[0]!.where ?? {})).toBe(false);
    expect('version' in (outfitUpdates[0]!.data ?? {})).toBe(false);

    // 断言调用 deleteMany 物理删除旧关联，只保留 1 条新关联
    const itemDeletes = calls.filter((c) => c.op === 'deleteMany' && c.model === 'outfitItem');
    expect(itemDeletes).toHaveLength(1);
    expect(itemDeletes[0]!.where).toEqual({ outfitId });
    expect(memory.dump('outfitItem')).toHaveLength(1);
    expect(memory.dump('outfitItem')[0]!['itemId']).toBe(1002n);

    // 断言新插入的 outfitItem 不含 deletedAt / updatedAt
    const itemInserts = calls.filter((c) => c.op === 'insert' && c.model === 'outfitItem');
    expect(itemInserts).toHaveLength(1);
    expect('deletedAt' in itemInserts[0]!.data!).toBe(false);
    expect('updatedAt' in itemInserts[0]!.data!).toBe(false);
  });

  it('remove 软删 outfit 并物理清理 outfitItem 关联', async () => {
    const { memory, calls, service } = await setupHarness();
    const created = await service.create(USER, {
      familyId: FAMILY,
      name: '待删穿搭',
      itemIds: ['1001', '1002'],
    });
    const outfitId = BigInt(String(created['id']));
    expect(memory.dump('outfitItem')).toHaveLength(2);

    calls.length = 0;
    await service.remove(USER, outfitId);

    const outfitRow = memory.dump('outfit').find((r) => r['id'] === outfitId);
    expect(outfitRow?.['deletedAt']).toBeInstanceOf(Date);
    expect(memory.dump('outfitItem')).toHaveLength(0);

    const itemDeletes = calls.filter((c) => c.op === 'deleteMany' && c.model === 'outfitItem');
    expect(itemDeletes).toHaveLength(1);
    expect(itemDeletes[0]!.where).toEqual({ outfitId });

    await expect(service.detail(USER, outfitId)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    const listed = await service.list(USER, { mineOnly: true });
    expect(listed.items).toHaveLength(0);
  });

  it('跨 owner 物品隔离：创建或更新引用他人 itemId 均抛 NOT_FOUND 且事务回滚', async () => {
    const { memory, service } = await setupHarness();

    await expect(
      service.create(USER, {
        familyId: FAMILY,
        name: '越权穿搭',
        itemIds: ['2001'],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    expect(memory.dump('outfit')).toHaveLength(0);
    expect(memory.dump('outfitItem')).toHaveLength(0);

    const own = await service.create(USER, {
      familyId: FAMILY,
      name: '本人穿搭',
      itemIds: ['1001'],
    });
    const ownId = BigInt(String(own['id']));

    await expect(
      service.update(USER, ownId, {
        version: 0,
        itemIds: ['2001'],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    // 事务回滚后原有明细不受破坏
    const afterDetail = await service.detail(USER, ownId);
    expect((afterDetail['items'] as Array<Record<string, unknown>>).map((i) => i['id'])).toEqual([
      '1001',
    ]);
  });
});
