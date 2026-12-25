/**
 * 多账号协作、CAS 并发冲突、隐私越权与新增功能回归集成测试
 * ============================================================================
 * 全程走 `buildApp().dispatch()` 真实 HTTP/Dispatcher 8 段链
 * （resolveIdentity → loadUser → withFamily → withTrip → withOwner
 *   → validate → handler → responseEnvelope），不直接调 service。
 *
 * 覆盖历史 BLOCKED / NOT RUN 高优用例与问题 7 / 9 回归：
 *   1. A-06 / A-07 / A-09：多账号凭邀请码加入、重复加入幂等、非户主/外人越权矩阵、户主移除与解散
 *   2. D-11 / H-05：双账号并发编辑同一行程 & 同一共享清单项触发 CAS 409（VERSION_CONFLICT）
 *   3. H-08 / H-10：订单加密可见性、同家庭同行成员盲索引查找、家庭外账号与同家庭私有域越权矩阵
 *   4. G-07：行程包含 PERSONAL 私有清单项与 SHARED 共享清单项时，TRIP / ANNUAL 回忆快照绝不泄露私有清单
 *   5. 问题 9 & 7：trip_checklist_item / checklist_template / item 带 photoUrl 创建、更新与传 null 清空闭环
 *   6. H-04：行程标题与心愿标题包含 <script>alert(1)</script> 等特殊字符按纯文本安全存储与原样返回
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildApp,
  DEFAULT_DEV_SECRET,
  stubWechat,
  type BuiltApp,
} from '../src/composition-root.js';
import { MemoryTableDriver } from '../src/common/db/table-client.js';
import { ErrorCode } from '../src/common/errors/error-code.js';
import { dumpTable, mustOk, req, scaffold } from './helpers.js';

function freshApp(): BuiltApp {
  return buildApp({
    driver: new MemoryTableDriver(),
    tokenSecret: DEFAULT_DEV_SECRET,
    wechat: stubWechat(),
    mediaPublicBaseUrl: 'https://media.test',
    autoFinish: { enabled: false, lazyOnRead: false },
  });
}

async function login(app: BuiltApp, code: string): Promise<{ token: string; userId: string }> {
  const res = mustOk<{ token: string; user: { id: string } }>(
    await app.dispatch(req('POST', '/auth/login', { body: { code } })),
  );
  return { token: res.token, userId: res.user.id };
}

describe('A-06 / A-07 / A-09 · 多账号家庭协作与权限越权矩阵', () => {
  let app: BuiltApp;

  beforeEach(() => {
    app = freshApp();
  });

  it('邀请码加入、重复加入幂等、非户主越权拦截（403/404）与户主正常移除/解散', async () => {
    const ownerA = await login(app, 'fam-owner-a');
    const memberB = await login(app, 'fam-member-b');
    const outsiderC = await login(app, 'fam-outsider-c');

    // 1. A 建家庭拿邀请码
    const fam = mustOk<{ family: { id: string; inviteCode: string; name: string } }>(
      await app.dispatch(
        req('POST', '/families', {
          token: ownerA.token,
          body: { name: '幸福一家', displayName: '妈妈' },
        }),
      ),
    );
    const familyId = fam.family.id;
    const inviteCode = fam.family.inviteCode;
    expect(inviteCode).toBeTruthy();

    // 2. A 先加一个虚拟成员，后续用于验证 B 越权移除他人
    const virtualM = mustOk<{ member: { id: string; displayName: string } }>(
      await app.dispatch(
        req('POST', `/families/${familyId}/members`, {
          token: ownerA.token,
          body: { displayName: '小宝', isVirtual: true, role: 'MEMBER' },
        }),
      ),
    );

    // 3. A-06：B 凭邀请码加入家庭
    const firstJoin = mustOk<{
      family: { id: string };
      member: { id: string; role: string; userId: string };
      alreadyMember: boolean;
    }>(
      await app.dispatch(
        req('POST', '/families/join', {
          token: memberB.token,
          body: { inviteCode, displayName: '爸爸' },
        }),
      ),
    );
    expect(firstJoin.family.id).toBe(familyId);
    expect(firstJoin.member.role).toBe('MEMBER');
    expect(firstJoin.member.userId).toBe(memberB.userId);
    expect(firstJoin.alreadyMember).toBe(false);

    // 4. A-07：B 凭同一邀请码重复加入 → 幂等，不重复插成员行
    const secondJoin = mustOk<{
      family: { id: string };
      member: { id: string };
      alreadyMember: boolean;
    }>(
      await app.dispatch(
        req('POST', '/families/join', {
          token: memberB.token,
          body: { inviteCode, displayName: '想改个名' },
        }),
      ),
    );
    expect(secondJoin.alreadyMember).toBe(true);
    expect(secondJoin.member.id).toBe(firstJoin.member.id);

    const detail = mustOk<{ members: Array<{ id: string; role: string }>; memberCount: number }>(
      await app.dispatch(req('GET', `/families/${familyId}`, { token: ownerA.token })),
    );
    expect(detail.memberCount).toBe(3); // A(OWNER) + 小宝 + B(MEMBER)

    // 无效邀请码 → 404 (4041 INVITE_CODE_INVALID)
    const badCode = await app.dispatch(
      req('POST', '/families/join', { token: outsiderC.token, body: { inviteCode: 'NOPE9999' } }),
    );
    expect(badCode.httpStatus).toBe(404);
    expect(badCode.envelope.code).toBe(ErrorCode.INVITE_CODE_INVALID);

    // 5. A-09：家庭外账号 C 越权探查家庭资源 → 网关同形 404（不暴露存在性）
    const cRead = await app.dispatch(
      req('GET', `/families/${familyId}`, { token: outsiderC.token }),
    );
    const cDeleteMember = await app.dispatch(
      req('DELETE', `/families/members/${firstJoin.member.id}`, { token: outsiderC.token }),
    );
    const cDissolve = await app.dispatch(
      req('DELETE', `/families/${familyId}`, { token: outsiderC.token }),
    );
    expect(cRead.httpStatus).toBe(404);
    expect(cDeleteMember.httpStatus).toBe(404);
    expect(cDissolve.httpStatus).toBe(404);

    // 6. A-09：非户主成员 B 尝试移除其他成员 / 改家庭名 / 解散家庭 → 403 FORBIDDEN
    const bRemoveVirtual = await app.dispatch(
      req('DELETE', `/families/members/${virtualM.member.id}`, { token: memberB.token }),
    );
    expect(bRemoveVirtual.httpStatus).toBe(403);
    expect(bRemoveVirtual.envelope.code).toBe(ErrorCode.FORBIDDEN);

    const ownerMember = detail.members.find((m) => m.role === 'OWNER')!;
    const bRemoveOwner = await app.dispatch(
      req('DELETE', `/families/members/${ownerMember.id}`, { token: memberB.token }),
    );
    expect(bRemoveOwner.httpStatus).toBe(403);
    expect(bRemoveOwner.envelope.code).toBe(ErrorCode.FORBIDDEN);

    const bRename = await app.dispatch(
      req('PATCH', `/families/${familyId}`, {
        token: memberB.token,
        body: { name: '篡改家庭名' },
      }),
    );
    expect(bRename.httpStatus).toBe(403);

    const bDissolve = await app.dispatch(
      req('DELETE', `/families/${familyId}`, { token: memberB.token }),
    );
    expect(bDissolve.httpStatus).toBe(403);
    expect(bDissolve.envelope.code).toBe(ErrorCode.FORBIDDEN);

    // 确认越权操作后家庭数据毫发无损
    const stillIntact = mustOk<{ family: { name: string }; memberCount: number }>(
      await app.dispatch(req('GET', `/families/${familyId}`, { token: ownerA.token })),
    );
    expect(stillIntact.family.name).toBe('幸福一家');
    expect(stillIntact.memberCount).toBe(3);

    // 7. 户主 A 正常移除成员 B，并解散家庭
    mustOk(
      await app.dispatch(
        req('DELETE', `/families/members/${firstJoin.member.id}`, { token: ownerA.token }),
      ),
    );
    const afterRemove = mustOk<{ memberCount: number }>(
      await app.dispatch(req('GET', `/families/${familyId}`, { token: ownerA.token })),
    );
    expect(afterRemove.memberCount).toBe(2);

    // B 被移除后不可再读取该家庭
    const bAfterRemove = await app.dispatch(
      req('GET', `/families/${familyId}`, { token: memberB.token }),
    );
    expect(bAfterRemove.httpStatus).toBe(404);

    // 户主解散家庭成功；解散后不可再读取，旧邀请码也失效
    mustOk(await app.dispatch(req('DELETE', `/families/${familyId}`, { token: ownerA.token })));
    const aAfterDissolve = await app.dispatch(
      req('GET', `/families/${familyId}`, { token: ownerA.token }),
    );
    expect(aAfterDissolve.httpStatus).toBe(404);

    const joinDissolved = await app.dispatch(
      req('POST', '/families/join', { token: memberB.token, body: { inviteCode } }),
    );
    expect(joinDissolved.httpStatus).toBe(404);
    expect(joinDissolved.envelope.code).toBe(ErrorCode.INVITE_CODE_INVALID);
  });
});

describe('D-11 / H-05 · 双账号并发乐观锁 CAS 409', () => {
  let app: BuiltApp;

  beforeEach(() => {
    app = freshApp();
  });

  it('双账号同读相同 version 后，先写成功、后写以旧 version 触发 409（行程 + 清单项）', async () => {
    const a = await scaffold(app, 'cas-owner-a', {
      startDate: '2027-07-01',
      endDate: '2027-07-05',
    });
    const b = await login(app, 'cas-member-b');

    // B 加入 A 的家庭与行程
    const famDetail = mustOk<{ family: { inviteCode: string } }>(
      await app.dispatch(req('GET', `/families/${a.familyId}`, { token: a.token })),
    );
    mustOk(
      await app.dispatch(
        req('POST', '/families/join', {
          token: b.token,
          body: { inviteCode: famDetail.family.inviteCode },
        }),
      ),
    );
    mustOk(
      await app.dispatch(
        req('POST', `/trips/${a.tripId}/members`, {
          token: a.token,
          body: { userId: b.userId, displayName: '同伴B', role: 'MEMBER' },
        }),
      ),
    );

    // D-11：A 和 B 同时读同一行程，拿到相同的 version
    const readA = mustOk<{ trip: { version: number; title: string } }>(
      await app.dispatch(req('GET', `/trips/${a.tripId}`, { token: a.token })),
    );
    const readB = mustOk<{ trip: { version: number; title: string } }>(
      await app.dispatch(req('GET', `/trips/${a.tripId}`, { token: b.token })),
    );
    expect(readA.trip.version).toBe(0);
    expect(readB.trip.version).toBe(readA.trip.version);

    // A 先更新成功 → version 递增为 1
    const updateA = mustOk<{ trip: { version: number; title: string } }>(
      await app.dispatch(
        req('PATCH', `/trips/${a.tripId}`, {
          token: a.token,
          body: { version: readA.trip.version, title: '青岛海风三日游（A改）' },
        }),
      ),
    );
    expect(updateA.trip.version).toBe(1);
    expect(updateA.trip.title).toBe('青岛海风三日游（A改）');

    // B 用旧 version 提交更新 → 必须返回 409 VERSION_CONFLICT（4090），且不覆盖 A 的写入
    const conflictB = await app.dispatch(
      req('PATCH', `/trips/${a.tripId}`, {
        token: b.token,
        body: { version: readB.trip.version, title: '烟台赶海（B旧版本覆盖）' },
      }),
    );
    expect(conflictB.httpStatus).toBe(409);
    expect(conflictB.envelope.code).toBe(ErrorCode.VERSION_CONFLICT);

    const afterConflict = mustOk<{ trip: { version: number; title: string } }>(
      await app.dispatch(req('GET', `/trips/${a.tripId}`, { token: b.token })),
    );
    expect(afterConflict.trip.version).toBe(1);
    expect(afterConflict.trip.title).toBe('青岛海风三日游（A改）');

    // B 刷新拿到最新 version 后再提交 → 成功推进到 version 2
    const retryB = mustOk<{ trip: { version: number; title: string } }>(
      await app.dispatch(
        req('PATCH', `/trips/${a.tripId}`, {
          token: b.token,
          body: { version: afterConflict.trip.version, title: '青岛+威海四日游（B刷新后）' },
        }),
      ),
    );
    expect(retryB.trip.version).toBe(2);
    expect(retryB.trip.title).toBe('青岛+威海四日游（B刷新后）');

    // H-05：双账号并发勾选同一共享清单项 → 后写者同样收到 409 VERSION_CONFLICT
    const sharedItem = mustOk<{ id: string; version: number; checked: boolean }>(
      await app.dispatch(
        req('POST', '/checklists/items', {
          token: a.token,
          body: {
            tripId: a.tripId,
            familyId: a.familyId,
            name: '防晒喷雾',
            scope: 'SHARED',
          },
        }),
      ),
    );
    expect(sharedItem.version).toBe(0);

    const aToggle = mustOk<{ version: number; checked: boolean }>(
      await app.dispatch(
        req('POST', `/checklists/items/${sharedItem.id}/toggle`, {
          token: a.token,
          body: { version: sharedItem.version, checked: true },
        }),
      ),
    );
    expect(aToggle.version).toBe(1);
    expect(aToggle.checked).toBe(true);

    const bStaleToggle = await app.dispatch(
      req('POST', `/checklists/items/${sharedItem.id}/toggle`, {
        token: b.token,
        body: { version: sharedItem.version, checked: false },
      }),
    );
    expect(bStaleToggle.httpStatus).toBe(409);
    expect(bStaleToggle.envelope.code).toBe(ErrorCode.VERSION_CONFLICT);
  });
});

describe('H-08 / H-10 · 订单加密可见性与双账号越权隔离', () => {
  let app: BuiltApp;

  beforeEach(() => {
    app = freshApp();
  });

  it('同家庭同行成员可按订单号盲索引查找与解密，家庭外账号 C 无法访问行程/订单/私人清单', async () => {
    const a = await scaffold(app, 'sec-a', { startDate: '2027-08-10', endDate: '2027-08-14' });
    const bSameTrip = await login(app, 'sec-b-trip');
    const dFamilyOnly = await login(app, 'sec-d-family-only');
    const outsiderC = await scaffold(app, 'sec-c-outsider', {
      startDate: '2027-09-01',
      endDate: '2027-09-03',
    });

    const famA = mustOk<{ family: { inviteCode: string } }>(
      await app.dispatch(req('GET', `/families/${a.familyId}`, { token: a.token })),
    );
    // B 和 D 都加入家庭 A，但只有 B 加入行程 T
    mustOk(
      await app.dispatch(
        req('POST', '/families/join', {
          token: bSameTrip.token,
          body: { inviteCode: famA.family.inviteCode },
        }),
      ),
    );
    mustOk(
      await app.dispatch(
        req('POST', '/families/join', {
          token: dFamilyOnly.token,
          body: { inviteCode: famA.family.inviteCode },
        }),
      ),
    );
    mustOk(
      await app.dispatch(
        req('POST', `/trips/${a.tripId}/members`, {
          token: a.token,
          body: { userId: bSameTrip.userId, displayName: '同行B', role: 'MEMBER' },
        }),
      ),
    );

    // A 创建敏感预订订单 + A 私人清单项 + A 个人物品
    const bookingA = mustOk<{ booking: Record<string, unknown> }>(
      await app.dispatch(
        req('POST', '/bookings', {
          token: a.token,
          body: {
            tripId: a.tripId,
            familyId: a.familyId,
            type: 'FLIGHT',
            title: 'CA1831 北京→札幌',
            orderNo: 'AIR-SECRET-2027',
            orderLink: 'https://airline.example.com/ticket/secret-token',
            contact: '值班客服 400-888-9999',
          },
        }),
      ),
    );
    const bookingId = String(bookingA.booking['id']);

    // 落库物理行检查：明文列全 null，密文列与盲索引列为 Buffer
    const bookingRows = dumpTable(app, 'booking');
    expect(bookingRows).toHaveLength(1);
    expect(bookingRows[0]!['orderNo']).toBeNull();
    expect(bookingRows[0]!['orderLink']).toBeNull();
    expect(bookingRows[0]!['contact']).toBeNull();
    expect(Buffer.isBuffer(bookingRows[0]!['orderNoEnc'])).toBe(true);
    expect(Buffer.isBuffer(bookingRows[0]!['orderNoBlind'])).toBe(true);

    const personalChecklistA = mustOk<{ id: string; name: string }>(
      await app.dispatch(
        req('POST', '/checklists/items', {
          token: a.token,
          body: {
            tripId: a.tripId,
            familyId: a.familyId,
            name: 'A的私人银行卡密码提示',
            scope: 'PERSONAL',
            kind: 'PACK',
          },
        }),
      ),
    );

    const personalItemA = mustOk<{ item: { id: string } }>(
      await app.dispatch(
        req('POST', '/items', {
          token: a.token,
          body: {
            familyId: a.familyId,
            name: 'A的私人护照夹',
            photoUrl: 'https://media.test/i/passport.jpg',
          },
        }),
      ),
    );

    // 1. H-08：同家庭同行成员 B 可正常按订单号盲索引查找，且响应不含密文列名
    const findByB = mustOk<{ found: boolean; booking: Record<string, unknown> | null }>(
      await app.dispatch(
        req('POST', '/bookings/find-by-order-no', {
          token: bSameTrip.token,
          body: { orderNo: 'AIR-SECRET-2027', familyId: a.familyId, tripId: a.tripId },
        }),
      ),
    );
    expect(findByB.found).toBe(true);
    expect(findByB.booking?.['id']).toBe(bookingId);
    expect(findByB.booking?.['orderNo']).toBe('AIR-SECRET-2027');
    expect(findByB.booking?.['orderLink']).toBe('https://airline.example.com/ticket/secret-token');
    expect(findByB.booking?.['contact']).toBe('值班客服 400-888-9999');
    for (const secretCol of ['orderNoEnc', 'orderLinkEnc', 'contactEnc', 'orderNoBlind']) {
      expect(Object.keys(findByB.booking ?? {})).not.toContain(secretCol);
    }

    // 同家庭同行成员 B 读列表 / 详情也能正确解密
    const listByB = mustOk<{ items: Array<Record<string, unknown>> }>(
      await app.dispatch(
        req('GET', '/bookings', { token: bSameTrip.token, query: { tripId: a.tripId } }),
      ),
    );
    expect(listByB.items).toHaveLength(1);
    expect(listByB.items[0]?.['orderNo']).toBe('AIR-SECRET-2027');

    // 2. 同家庭但未参加该行程的成员 D 不可读取/盲索引查找行程订单
    const dReadBooking = await app.dispatch(
      req('GET', `/bookings/${bookingId}`, { token: dFamilyOnly.token }),
    );
    const dFindBooking = await app.dispatch(
      req('POST', '/bookings/find-by-order-no', {
        token: dFamilyOnly.token,
        body: { orderNo: 'AIR-SECRET-2027', familyId: a.familyId, tripId: a.tripId },
      }),
    );
    expect(dReadBooking.httpStatus).toBe(404);
    expect(dFindBooking.httpStatus).toBe(404);

    // 3. H-10：同家庭同行成员 B 也不可访问 A 的 PRIVATE 资源（私人清单 & 个人物品）
    const bReadPrivateChecklist = await app.dispatch(
      req('GET', `/checklists/items/${personalChecklistA.id}`, { token: bSameTrip.token }),
    );
    const bReadPersonalItem = await app.dispatch(
      req('GET', `/items/${personalItemA.item.id}`, { token: bSameTrip.token }),
    );
    expect(bReadPrivateChecklist.httpStatus).toBe(404);
    expect(bReadPersonalItem.httpStatus).toBe(404);

    // 清单列表只返回折叠占位，绝不泄露私有内容
    const bChecklistList = mustOk<Array<Record<string, unknown>>>(
      await app.dispatch(
        req('GET', '/checklists/items', { token: bSameTrip.token, query: { tripId: a.tripId } }),
      ),
    );
    expect(JSON.stringify(bChecklistList)).not.toContain('A的私人银行卡密码提示');
    expect(bChecklistList.some((x) => x['type'] === 'LOCKED_PRIVATE')).toBe(true);

    // 4. H-10：家庭外账号 C 无法访问家庭 A 的行程、预订订单、盲索引与私人清单
    const cGetTrip = await app.dispatch(
      req('GET', `/trips/${a.tripId}`, { token: outsiderC.token }),
    );
    const cPatchTrip = await app.dispatch(
      req('PATCH', `/trips/${a.tripId}`, {
        token: outsiderC.token,
        body: { version: 0, title: '越权修改' },
      }),
    );
    const cGetBooking = await app.dispatch(
      req('GET', `/bookings/${bookingId}`, { token: outsiderC.token }),
    );
    const cFindBooking = await app.dispatch(
      req('POST', '/bookings/find-by-order-no', {
        token: outsiderC.token,
        body: { orderNo: 'AIR-SECRET-2027', familyId: a.familyId, tripId: a.tripId },
      }),
    );
    const cGetChecklist = await app.dispatch(
      req('GET', `/checklists/items/${personalChecklistA.id}`, { token: outsiderC.token }),
    );
    const cGetItem = await app.dispatch(
      req('GET', `/items/${personalItemA.item.id}`, { token: outsiderC.token }),
    );

    expect(cGetTrip.httpStatus).toBe(404);
    expect(cPatchTrip.httpStatus).toBe(404);
    expect(cGetBooking.httpStatus).toBe(404);
    expect(cFindBooking.httpStatus).toBe(404);
    expect(cGetChecklist.httpStatus).toBe(404);
    expect(cGetItem.httpStatus).toBe(404);
  });
});

describe('G-07 · 私人清单不泄露进出行/年度回忆快照', () => {
  let app: BuiltApp;

  beforeEach(() => {
    app = freshApp();
  });

  it('TRIP 与 ANNUAL 回忆快照绝不包含 PERSONAL 私有清单项或私有物品信息', async () => {
    const a = await scaffold(app, 'mem-priv-a', {
      startDate: '2027-05-01',
      endDate: '2027-05-04',
    });
    const b = await login(app, 'mem-priv-b');

    const famA = mustOk<{ family: { inviteCode: string } }>(
      await app.dispatch(req('GET', `/families/${a.familyId}`, { token: a.token })),
    );
    mustOk(
      await app.dispatch(
        req('POST', '/families/join', {
          token: b.token,
          body: { inviteCode: famA.family.inviteCode },
        }),
      ),
    );

    const secretChecklistName = '绝密个人清单项-给伴侣的求婚戒指';
    const secretItemName = '绝密个人物品-私人日记本';

    // 写入 PERSONAL 私有清单、SHARED 共享清单、个人物品、共享日程与花销
    mustOk(
      await app.dispatch(
        req('POST', '/checklists/items', {
          token: a.token,
          body: {
            tripId: a.tripId,
            familyId: a.familyId,
            name: secretChecklistName,
            scope: 'PERSONAL',
            kind: 'PACK',
          },
        }),
      ),
    );
    mustOk(
      await app.dispatch(
        req('POST', '/checklists/items', {
          token: a.token,
          body: {
            tripId: a.tripId,
            familyId: a.familyId,
            name: '公共野餐垫',
            scope: 'SHARED',
            kind: 'PACK',
          },
        }),
      ),
    );
    mustOk(
      await app.dispatch(
        req('POST', '/items', {
          token: a.token,
          body: { familyId: a.familyId, name: secretItemName },
        }),
      ),
    );
    mustOk(
      await app.dispatch(
        req('POST', '/itineraries', {
          token: a.token,
          body: {
            tripId: a.tripId,
            familyId: a.familyId,
            title: '五一滨海公园散步',
            startAt: '2027-05-02T10:00',
            sort: 1,
          },
        }),
      ),
    );

    // 生成 TRIP 回忆与 ANNUAL 回忆
    const tripMem = mustOk<{ memory: { id: string }; snapshot: Record<string, unknown> }>(
      await app.dispatch(
        req('POST', '/memories/generate-trip', {
          token: a.token,
          body: { tripId: a.tripId },
        }),
      ),
    );
    const annualMem = mustOk<{ memory: { id: string }; snapshot: Record<string, unknown> }>(
      await app.dispatch(
        req('POST', '/memories/generate-annual', {
          token: a.token,
          body: { familyId: a.familyId, year: 2027 },
        }),
      ),
    );

    // 同家庭成员 B 读取回忆详情，断言快照完全不含任何私有内容
    const bReadTripMem = mustOk<{ snapshot: Record<string, unknown> }>(
      await app.dispatch(req('GET', `/memories/${tripMem.memory.id}`, { token: b.token })),
    );
    const bReadAnnualMem = mustOk<{ snapshot: Record<string, unknown> }>(
      await app.dispatch(req('GET', `/memories/${annualMem.memory.id}`, { token: b.token })),
    );

    for (const payload of [
      tripMem.snapshot,
      annualMem.snapshot,
      bReadTripMem.snapshot,
      bReadAnnualMem.snapshot,
    ]) {
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain(secretChecklistName);
      expect(serialized).not.toContain(secretItemName);
      expect(serialized).not.toContain('PERSONAL');
    }

    // 共享日程正常出现在 TRIP 回忆快照中
    expect(JSON.stringify(bReadTripMem.snapshot)).toContain('五一滨海公园散步');
  });
});

describe('问题 9 & 7 · 清单拍照与个人物品图片全链路回归', () => {
  let app: BuiltApp;

  beforeEach(() => {
    app = freshApp();
  });

  it('trip_checklist_item 带 photoUrl 创建 / 列表详情读回 / 更新 / 传 null 清空', async () => {
    const s = await scaffold(app, 'photo-checklist');

    const created = mustOk<{ id: string; version: number; photoUrl: string | null }>(
      await app.dispatch(
        req('POST', '/checklists/items', {
          token: s.token,
          body: {
            tripId: s.tripId,
            familyId: s.familyId,
            name: '折叠婴儿车',
            scope: 'SHARED',
            kind: 'PACK',
            category: '母婴',
            photoUrl: 'https://media.test/c/stroller-v1.jpg',
          },
        }),
      ),
    );
    expect(created.photoUrl).toBe('https://media.test/c/stroller-v1.jpg');

    const listed = mustOk<Array<{ id: string; photoUrl: string | null }>>(
      await app.dispatch(
        req('GET', '/checklists/items', { token: s.token, query: { tripId: s.tripId } }),
      ),
    );
    expect(listed.find((x) => x.id === created.id)?.photoUrl).toBe(
      'https://media.test/c/stroller-v1.jpg',
    );

    // 更换照片（CAS version 0 → 1）
    const updated = mustOk<{ version: number; photoUrl: string | null }>(
      await app.dispatch(
        req('PATCH', `/checklists/items/${created.id}`, {
          token: s.token,
          body: { version: created.version, photoUrl: 'https://media.test/c/stroller-v2.jpg' },
        }),
      ),
    );
    expect(updated.version).toBe(1);
    expect(updated.photoUrl).toBe('https://media.test/c/stroller-v2.jpg');

    // 清空照片（photoUrl: null, version 1 → 2）
    const cleared = mustOk<{ version: number; photoUrl: string | null }>(
      await app.dispatch(
        req('PATCH', `/checklists/items/${created.id}`, {
          token: s.token,
          body: { version: updated.version, photoUrl: null },
        }),
      ),
    );
    expect(cleared.version).toBe(2);
    expect(cleared.photoUrl).toBeNull();

    const detail = mustOk<{ photoUrl: string | null }>(
      await app.dispatch(req('GET', `/checklists/items/${created.id}`, { token: s.token })),
    );
    expect(detail.photoUrl).toBeNull();
  });

  it('checklist_template 条目带 photoUrl 套用到行程并同步更新', async () => {
    const s = await scaffold(app, 'photo-template', {
      startDate: '2027-09-10',
      endDate: '2027-09-12',
    });

    const tpl = mustOk<{
      template: { id: string; version: number; items: Array<{ name: string; photoUrl?: string }> };
    }>(
      await app.dispatch(
        req('POST', '/checklists/templates', {
          token: s.token,
          body: {
            familyId: s.familyId,
            name: '摄影器材清单',
            scope: 'SHARED',
            items: [
              {
                name: '微单相机',
                quantity: 1,
                category: '电子',
                photoUrl: 'https://media.test/c/camera.jpg',
              },
            ],
          },
        }),
      ),
    );
    expect(tpl.template.items[0]?.photoUrl).toBe('https://media.test/c/camera.jpg');

    mustOk(
      await app.dispatch(
        req('POST', '/checklists/templates/apply', {
          token: s.token,
          body: { templateId: tpl.template.id, tripId: s.tripId, familyId: s.familyId },
        }),
      ),
    );

    const itemsAfterApply = mustOk<Array<{ name: string; photoUrl: string | null }>>(
      await app.dispatch(
        req('GET', '/checklists/items', { token: s.token, query: { tripId: s.tripId } }),
      ),
    );
    expect(itemsAfterApply.find((i) => i.name === '微单相机')?.photoUrl).toBe(
      'https://media.test/c/camera.jpg',
    );
  });

  it('item（个人物品库）带 photoUrl 创建 / 读取 / 更新 / 传 null 清空（且保持 PRIVATE 隔离）', async () => {
    const a = await scaffold(app, 'photo-item-a');
    const b = await login(app, 'photo-item-b');

    const famA = mustOk<{ family: { inviteCode: string } }>(
      await app.dispatch(req('GET', `/families/${a.familyId}`, { token: a.token })),
    );
    mustOk(
      await app.dispatch(
        req('POST', '/families/join', {
          token: b.token,
          body: { inviteCode: famA.family.inviteCode },
        }),
      ),
    );

    const created = mustOk<{ item: { id: string; version: number; photoUrl: string | null } }>(
      await app.dispatch(
        req('POST', '/items', {
          token: a.token,
          body: {
            familyId: a.familyId,
            name: '防风冲锋衣',
            category: '衣物',
            quantity: 1,
            photoUrl: 'https://media.test/i/jacket-v1.jpg',
          },
        }),
      ),
    );
    expect(created.item.photoUrl).toBe('https://media.test/i/jacket-v1.jpg');

    // 同家庭成员 B 仍不可读或修改该个人物品
    const bRead = await app.dispatch(req('GET', `/items/${created.item.id}`, { token: b.token }));
    expect(bRead.httpStatus).toBe(404);

    // 本人列表读回
    const listA = mustOk<{ items: Array<{ id: string; photoUrl: string | null }> }>(
      await app.dispatch(req('GET', '/items', { token: a.token })),
    );
    expect(listA.items.find((x) => x.id === created.item.id)?.photoUrl).toBe(
      'https://media.test/i/jacket-v1.jpg',
    );

    // 更新 photoUrl
    const updated = mustOk<{ item: { version: number; photoUrl: string | null } }>(
      await app.dispatch(
        req('PATCH', `/items/${created.item.id}`, {
          token: a.token,
          body: { version: created.item.version, photoUrl: 'https://media.test/i/jacket-v2.jpg' },
        }),
      ),
    );
    expect(updated.item.version).toBe(created.item.version + 1);
    expect(updated.item.photoUrl).toBe('https://media.test/i/jacket-v2.jpg');

    // 清空 photoUrl
    const cleared = mustOk<{ item: { version: number; photoUrl: string | null } }>(
      await app.dispatch(
        req('PATCH', `/items/${created.item.id}`, {
          token: a.token,
          body: { version: updated.item.version, photoUrl: null },
        }),
      ),
    );
    expect(cleared.item.version).toBe(updated.item.version + 1);
    expect(cleared.item.photoUrl).toBeNull();

    const detail = mustOk<{ item: { photoUrl: string | null } }>(
      await app.dispatch(req('GET', `/items/${created.item.id}`, { token: a.token })),
    );
    expect(detail.item.photoUrl).toBeNull();
  });
});

describe('H-04 · 特殊字符与 XSS / SQL 注入载荷纯文本安全存储', () => {
  let app: BuiltApp;

  beforeEach(() => {
    app = freshApp();
  });

  it('行程标题与心愿标题包含 <script>alert(1)</script> 等特殊字符按纯文本原样往返且不破坏数据', async () => {
    const s = await scaffold(app, 'xss-safe');

    const xssTitle = `<script>alert(1)</script> " ' \\ ; DROP TABLE trip; --`;
    const xssDest = `"><img src=x onerror=alert('xss')>`;
    const xssWishTitle = `<svg onload=alert(1)>海边看日落 & "烧烤"`;
    const xssWishDesc = `{"nested": true} \n <script>document.cookie</script> ' OR '1'='1`;

    const tripCreated = mustOk<{ trip: { id: string; title: string; destinationsJson: unknown } }>(
      await app.dispatch(
        req('POST', '/trips', {
          token: s.token,
          body: {
            familyId: s.familyId,
            title: xssTitle,
            startDate: '2027-10-01',
            endDate: '2027-10-03',
            destinations: [{ name: xssDest }],
          },
        }),
      ),
    );
    expect(tripCreated.trip.title).toBe(xssTitle);

    const tripDetail = mustOk<{ trip: { title: string; destinationsJson: unknown } }>(
      await app.dispatch(req('GET', `/trips/${tripCreated.trip.id}`, { token: s.token })),
    );
    expect(tripDetail.trip.title).toBe(xssTitle);

    const wishCreated = mustOk<{ wish: { id: string; title: string; description: string | null } }>(
      await app.dispatch(
        req('POST', '/wishes', {
          token: s.token,
          body: {
            familyId: s.familyId,
            title: xssWishTitle,
            description: xssWishDesc,
          },
        }),
      ),
    );
    expect(wishCreated.wish.title).toBe(xssWishTitle);
    expect(wishCreated.wish.description).toBe(xssWishDesc);

    const wishList = mustOk<{
      items: Array<{ id: string; title: string; description: string | null }>;
    }>(
      await app.dispatch(
        req('GET', '/wishes', { token: s.token, query: { familyId: s.familyId } }),
      ),
    );
    const hitWish = wishList.items.find((w) => w.id === wishCreated.wish.id);
    expect(hitWish?.title).toBe(xssWishTitle);
    expect(hitWish?.description).toBe(xssWishDesc);

    // 原先脚手架建的行程仍正常存在，未受任何破坏
    const tripsAfter = mustOk<{ items: Array<{ id: string }> }>(
      await app.dispatch(req('GET', '/trips', { token: s.token })),
    );
    expect(tripsAfter.items.map((t) => t.id)).toContain(s.tripId);
    expect(tripsAfter.items.map((t) => t.id)).toContain(tripCreated.trip.id);
  });
});
