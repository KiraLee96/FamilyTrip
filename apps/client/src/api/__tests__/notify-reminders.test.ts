/**
 * notify 域 · 出行提醒 CRUD、标记已读与订阅登记单元测试（Mock + HTTP 信封）
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const requestSpy = vi.fn();

vi.mock('@tarojs/taro', () => ({
  default: {
    request: (...args: unknown[]) => requestSpy(...args) as unknown,
    removeStorageSync: (): void => undefined,
    setStorageSync: (): void => undefined,
    getStorageSync: (): string => '',
  },
}));

import { createHttpClient } from '../http';
import { createMockClient } from '../mock';

describe('notify 域 · Mock 客户端 CRUD 与标记已读', () => {
  it('完整覆盖创建、查询、编辑（含 CAS 冲突）、标记已读与删除流程', async () => {
    const api = createMockClient();

    const initial = await api.listReminders({ tripId: '102' });
    expect(initial.length).toBeGreaterThanOrEqual(1);

    const created = await api.createReminder({
      receiverId: '1',
      tripId: '102',
      title: '提前两小时到机场办值机',
      content: '记得带全家人的身份证',
      remindAt: '2027-02-14T07:00',
      delivery: 'TODO_ONLY',
    });
    expect(created.title).toBe('提前两小时到机场办值机');
    expect(created.delivery).toBe('TODO_ONLY');
    expect(created.readAt).toBeNull();
    expect(created.version).toBe(0);

    const updated = await api.updateReminder(created.id, {
      version: created.version,
      title: '提前一小时到火车站',
      content: null,
      remindAt: '2027-02-14T08:00',
    });
    expect(updated.title).toBe('提前一小时到火车站');
    expect(updated.content).toBeNull();
    expect(updated.remindAt).toContain('2027-02-14T08:00');
    expect(updated.version).toBe(1);

    // 旧版本号应触发 409 冲突
    await expect(
      api.updateReminder(created.id, { version: 0, title: '过期版本' }),
    ).rejects.toMatchObject({ code: 409 });

    // 批量标记已读
    const markRes = await api.markRemindersRead([created.id]);
    expect(markRes.updated).toBe(1);
    expect(markRes.readAt).not.toBe('');

    const afterRead = (await api.listReminders({ tripId: '102' })).find((r) => r.id === created.id);
    expect(afterRead?.readAt).toBe(markRes.readAt);

    // 删除
    await api.deleteReminder(created.id);
    const afterDelete = (await api.listReminders({ tripId: '102' })).find(
      (r) => r.id === created.id,
    );
    expect(afterDelete).toBeUndefined();
  });

  it('registerReminderSubscription 幂等更新授权记录', async () => {
    const api = createMockClient();

    const s1 = await api.registerReminderSubscription({
      templateId: 'tpl_1',
      status: 'GRANTED',
      remainCount: 1,
    });
    expect(s1.status).toBe('GRANTED');
    expect(s1.remainCount).toBe(1);

    const s2 = await api.registerReminderSubscription({
      templateId: 'tpl_1',
      status: 'REVOKED',
      remainCount: 0,
    });
    expect(s2.id).toBe(s1.id);
    expect(s2.status).toBe('REVOKED');
    expect(s2.remainCount).toBe(0);

    const subs = await api.listReminderSubscriptions();
    expect(subs.filter((s) => s.templateId === 'tpl_1')).toHaveLength(1);
  });
});

describe('notify 域 · HTTP 适配层信封映射', () => {
  beforeEach(() => {
    requestSpy.mockReset();
  });

  it('listReminders 正确拼接 query 并映射后端 ReminderTask 行', async () => {
    requestSpy.mockResolvedValueOnce({
      statusCode: 200,
      data: {
        code: 0,
        message: 'ok',
        data: {
          items: [
            {
              id: '5001',
              receiverId: '1',
              createdBy: '1',
              tripId: '101',
              subscriptionId: null,
              title: '出发前查天气',
              content: '带折叠伞',
              remindAt: '2026-10-01T08:00:00.000Z',
              tz: 'Asia/Shanghai',
              channel: 'SUBSCRIBE',
              delivery: 'TODO_ONLY',
              mergedGroupId: null,
              status: 'PENDING',
              readAt: null,
              sentAt: null,
              retryCount: 0,
              version: 0,
              createdAt: '2026-09-30T10:00:00.000Z',
              updatedAt: '2026-09-30T10:00:00.000Z',
            },
          ],
          meta: { total: 1 },
        },
      },
    });

    const api = createHttpClient();
    const list = await api.listReminders({ tripId: '101', dueOnly: true });

    const [req] = requestSpy.mock.calls[0] as [{ method: string; url: string }];
    expect(req.method).toBe('GET');
    expect(req.url).toContain('/reminders?tripId=101&dueOnly=true');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: '5001',
      tripId: '101',
      title: '出发前查天气',
      delivery: 'TODO_ONLY',
      status: 'PENDING',
      readAt: null,
    });
  });

  it('createReminder / updateReminder / markRemindersRead / deleteReminder / registerSubscription 信封拆包正确', async () => {
    const sampleRow = {
      id: '5002',
      receiverId: '1',
      createdBy: '1',
      tripId: '101',
      subscriptionId: '77',
      title: '酒店退房',
      content: null,
      remindAt: '2026-10-03T11:30:00.000Z',
      tz: 'Asia/Shanghai',
      channel: 'SUBSCRIBE',
      delivery: 'NORMAL',
      mergedGroupId: null,
      status: 'PENDING',
      readAt: null,
      sentAt: null,
      retryCount: 0,
      version: 0,
      createdAt: '2026-10-01T08:00:00.000Z',
      updatedAt: '2026-10-01T08:00:00.000Z',
    };

    requestSpy
      .mockResolvedValueOnce({
        statusCode: 200,
        data: { code: 0, message: 'ok', data: { reminder: sampleRow } },
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: { reminder: { ...sampleRow, title: '中午退房', version: 1 } },
        },
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: { updated: 1, readAt: '2026-10-03T11:35:00.000Z' },
        },
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        data: { code: 0, message: 'ok', data: null },
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          code: 0,
          message: 'ok',
          data: {
            subscription: {
              id: '77',
              userId: '1',
              templateId: 'tpl_trip',
              status: 'GRANTED',
              grantedAt: '2026-10-01T08:00:00.000Z',
              expireAt: null,
              remainCount: 1,
              createdAt: '2026-10-01T08:00:00.000Z',
              updatedAt: '2026-10-01T08:00:00.000Z',
            },
          },
        },
      });

    const api = createHttpClient();

    const created = await api.createReminder({
      receiverId: '1',
      tripId: '101',
      subscriptionId: '77',
      title: '酒店退房',
      remindAt: '2026-10-03T11:30',
      delivery: 'NORMAL',
    });
    expect(created.id).toBe('5002');
    expect(created.subscriptionId).toBe('77');

    const updated = await api.updateReminder('5002', { version: 0, title: '中午退房' });
    expect(updated.title).toBe('中午退房');
    expect(updated.version).toBe(1);

    const marked = await api.markRemindersRead(['5002']);
    expect(marked).toEqual({ updated: 1, readAt: '2026-10-03T11:35:00.000Z' });

    await expect(api.deleteReminder('5002')).resolves.toBeUndefined();

    const sub = await api.registerReminderSubscription({
      templateId: 'tpl_trip',
      status: 'GRANTED',
      remainCount: 1,
    });
    expect(sub.id).toBe('77');
    expect(sub.status).toBe('GRANTED');
  });
});
