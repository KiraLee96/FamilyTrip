/**
 * checklist 域 · issue #32 回归（清单分组与物品改名）
 * ============================================================================
 * 锁三件事：
 *   1. 从长期清单引用到行程时，条目的 category（分组）必须原样带过去 ——
 *      这是验收「引用他人清单后分组结构保持不变」；
 *   2. 新增行程清单项可以落在指定分组（category 落库，不传 = 未分组）；
 *   3. 清单项可改名（PATCH 走 CAS），且模板改分组会同步到未成行行程、
 *      不回溯已归档行程。
 *
 * 用内存驱动跑 service 全链路（含事务 / change_log），断言真实落库行。
 */

import { describe, expect, it } from 'vitest';

import { MemoryTableDriver } from '../../common/db/table-client.js';
import { createDomainContext, type DomainContext } from '../domain-context.js';
import { ChecklistService } from './checklist.service.js';

const USER = 1n;
const FAMILY = 10n;
const TRIP = 20n;
const FINISHED_TRIP = 21n;
const TEMPLATE = 30n;

interface Harness {
  driver: MemoryTableDriver;
  service: ChecklistService;
}

/** 用户 / 家庭 / 行程 / 成员关系 —— 让 service 的权限与事务断言能通过 */
async function harness(): Promise<Harness> {
  const driver = new MemoryTableDriver();
  const ctx: DomainContext = createDomainContext({ reader: driver, runner: driver });
  const service = new ChecklistService({ ctx });

  await driver.insert('user', { id: USER, nickname: '妈妈', deletedAt: null });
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
  for (const [id, status] of [
    [TRIP, 'DRAFT'],
    [FINISHED_TRIP, 'FINISHED'],
  ] as const) {
    await driver.insert('trip', {
      id,
      familyId: FAMILY,
      createdBy: USER,
      leaderId: USER,
      title: '青岛看海',
      status,
      version: 0,
      deletedAt: null,
    });
    await driver.insert('tripMember', {
      id: id + 1000n,
      tripId: id,
      userId: USER,
      role: 'LEADER',
      accessLevel: 'ACTIVE',
      isExternal: false,
      managedBy: null,
      deletedAt: null,
    });
  }
  return { driver, service };
}

async function seedTemplate(driver: MemoryTableDriver): Promise<void> {
  await driver.insert('checklistTemplate', {
    id: TEMPLATE,
    familyId: FAMILY,
    scope: 'SHARED',
    ownerId: null,
    name: '家庭出行常用',
    itemsJson: [
      { name: '身份证', quantity: 1, category: '证件' },
      { name: '充电宝', quantity: 2, category: '电子' },
    ],
    version: 0,
    deletedAt: null,
  });
}

describe('issue #32 · 引用长期清单保留分组', () => {
  it('applyTemplate 把条目的 category 原样带到行程清单项', async () => {
    const { driver, service } = await harness();
    await seedTemplate(driver);

    const r = await service.applyTemplate(USER, {
      templateId: TEMPLATE,
      tripId: TRIP,
      familyId: FAMILY,
    });
    expect(r).toEqual({ created: 2, skipped: 0, alreadyApplied: false });

    const rows = await driver.findMany('tripChecklistItem', { where: { tripId: TRIP } });
    const byName = new Map(rows.map((row) => [String(row['name']), row]));
    expect(byName.get('身份证')?.['category']).toBe('证件');
    expect(byName.get('充电宝')?.['category']).toBe('电子');
    expect(byName.get('充电宝')?.['quantity']).toBe(2);
  });

  it('新增行程清单项可落指定分组；不传则不写空串', async () => {
    const { driver, service } = await harness();

    const grouped = await service.createItem(USER, {
      tripId: TRIP,
      familyId: FAMILY,
      name: '创可贴 x2',
      quantity: 2,
      sort: 0,
      scope: 'SHARED',
      kind: 'PACK',
      category: '药品',
    });
    expect(grouped['category']).toBe('药品');

    const plain = await service.createItem(USER, {
      tripId: TRIP,
      familyId: FAMILY,
      name: '雨伞',
      quantity: 1,
      sort: 1,
      scope: 'SHARED',
      kind: 'PACK',
    });
    const rows = await driver.findMany('tripChecklistItem', { where: { tripId: TRIP } });
    const plainRow = rows.find((row) => row['name'] === '雨伞');
    expect(plain['category']).toBeNull();
    expect(plainRow?.['category']).toBeNull();
  });

  it('清单项可改名（CAS），版本号递增', async () => {
    const { service } = await harness();
    const created = await service.createItem(USER, {
      tripId: TRIP,
      familyId: FAMILY,
      name: '身份证',
      quantity: 1,
      sort: 0,
      scope: 'SHARED',
      kind: 'PACK',
      category: '证件',
    });

    const updated = await service.updateItem(USER, BigInt(String(created['id'])), {
      version: Number(created['version']),
      name: '身份证（孩子）',
    });
    expect(updated['name']).toBe('身份证（孩子）');
    expect(updated['category']).toBe('证件');
    expect(Number(updated['version'])).toBe(Number(created['version']) + 1);
  });

  it('模板改分组同步到未成行行程，不回溯已归档行程', async () => {
    const { driver, service } = await harness();
    await seedTemplate(driver);
    await service.applyTemplate(USER, { templateId: TEMPLATE, tripId: TRIP, familyId: FAMILY });
    // 已归档行程里引用过同一套模板的历史行
    await driver.insert('tripChecklistItem', {
      id: 500n,
      tripId: FINISHED_TRIP,
      templateId: TEMPLATE,
      scope: 'SHARED',
      kind: 'PACK',
      ownerId: null,
      createdBy: USER,
      name: '身份证',
      quantity: 1,
      category: '证件',
      checked: false,
      sort: 0,
      version: 0,
      deletedAt: null,
    });

    const r = await service.updateTemplate(USER, TEMPLATE, {
      version: 0,
      items: [
        { name: '身份证', quantity: 1, category: '其他' },
        { name: '充电宝', quantity: 2, category: '电子' },
      ],
    });
    expect(r.synced?.['updated']).toBe(1);

    const openRows = await driver.findMany('tripChecklistItem', { where: { tripId: TRIP } });
    expect(openRows.find((row) => row['name'] === '身份证')?.['category']).toBe('其他');

    const finishedRows = await driver.findMany('tripChecklistItem', {
      where: { tripId: FINISHED_TRIP },
    });
    expect(finishedRows.find((row) => row['name'] === '身份证')?.['category']).toBe('证件');
  });

  it('list 返回引用项的 templateName（模板被软删后仍保留原清单名）', async () => {
    const { service, driver } = await harness();
    await seedTemplate(driver);
    await service.applyTemplate(USER, { templateId: TEMPLATE, tripId: TRIP, familyId: FAMILY });

    const beforeDel = await service.list(USER, { tripId: TRIP });
    expect(beforeDel.items.length).toBeGreaterThan(0);
    expect((beforeDel.items[0] as Record<string, unknown>)['templateName']).toBe('家庭出行常用');

    await service.removeTemplate(USER, TEMPLATE);
    const afterDel = await service.list(USER, { tripId: TRIP });
    expect((afterDel.items[0] as Record<string, unknown>)['templateName']).toBe('家庭出行常用');
  });

  it('清单项支持 photoUrl 的创建、修改与清除，且模板照片随引用与同步生效', async () => {
    const { service, driver } = await harness();
    await seedTemplate(driver);
    const created = await service.createItem(USER, {
      tripId: TRIP,
      familyId: FAMILY,
      name: '防晒霜',
      quantity: 1,
      sort: 0,
      scope: 'SHARED',
      kind: 'PACK',
      category: '洗护',
      photoUrl: 'https://cdn.example.com/i/1/sunscreen.jpg',
    });
    expect(created['photoUrl']).toBe('https://cdn.example.com/i/1/sunscreen.jpg');

    const updated = await service.updateItem(USER, BigInt(String(created['id'])), {
      version: Number(created['version']),
      photoUrl: null,
    });
    expect(updated['photoUrl']).toBeNull();

    // 模板带 photoUrl → applyTemplate 复制 → updateTemplate 改照片同步到未成行行程
    await service.updateTemplate(USER, TEMPLATE, {
      version: 0,
      items: [
        {
          name: '身份证',
          quantity: 1,
          category: '证件',
          photoUrl: 'https://cdn.example.com/i/1/id-card.jpg',
        },
      ],
    });
    await service.applyTemplate(USER, { templateId: TEMPLATE, tripId: TRIP, familyId: FAMILY });
    let rows = await driver.findMany('tripChecklistItem', {
      where: { tripId: TRIP, templateId: TEMPLATE },
    });
    expect(rows[0]?.['photoUrl']).toBe('https://cdn.example.com/i/1/id-card.jpg');

    await service.updateTemplate(USER, TEMPLATE, {
      version: 1,
      items: [
        {
          name: '身份证',
          quantity: 1,
          category: '证件',
          photoUrl: 'https://cdn.example.com/i/1/id-card-v2.jpg',
        },
      ],
    });
    rows = await driver.findMany('tripChecklistItem', {
      where: { tripId: TRIP, templateId: TEMPLATE },
    });
    expect(rows[0]?.['photoUrl']).toBe('https://cdn.example.com/i/1/id-card-v2.jpg');
  });
});
