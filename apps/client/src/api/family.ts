/**
 * 默认家庭兜底（2026-11-30「新建家庭改为可选而非必选」）
 * ============================================================================
 * 反馈：用户不一定是家庭，新建家庭不该是必选的前置步骤。
 *
 * 这里提供**惰性兜底**：需要家庭作用域的写操作（创建行程 / 提心愿）先取我的家庭；
 * 还没有家庭就自动建一个只有自己的「我的家庭」，用户不必先走建家庭流程。
 * 家庭的创建入口仍在「我的」页，可随时改名、邀请家人或凭邀请码加入其他家庭。
 *
 * 🔴 口径：
 *   · 已有家庭 → 直接用第一个（与 http.resolveFamilyId 的单家庭既有假设一致）；
 *   · 单航班（按 client 隔离）：并发调用只建一次，避免两个入口同时点出两个家庭；
 *   · 不做持久缓存：以服务端 listFamilies 为准，解散 / 加入后立刻生效。
 */
import type { ApiClient } from './client';
import type { Family } from './types';

/** 自动创建的家庭名称；用户可在「我的」页随时改名 */
export const DEFAULT_FAMILY_NAME = '我的家庭';

type FamilyEnsurer = Pick<ApiClient, 'listFamilies' | 'createFamily'>;

const provisioning = new WeakMap<FamilyEnsurer, Promise<Family>>();

/**
 * 取默认家庭；没有就创建一个只有自己的家庭（幂等：并发只建一次）。
 * 显式传入 ApiClient（而不是在模块里 import 单例），便于单测注入桩客户端，
 * 也避免 api/index 的 Taro 运行时依赖被纯逻辑单测带进来。
 */
export function ensureFamily(client: FamilyEnsurer): Promise<Family> {
  const running = provisioning.get(client);
  if (running !== undefined) return running;

  const task = run(client).finally(() => {
    provisioning.delete(client);
  });
  provisioning.set(client, task);
  return task;
}

async function run(client: FamilyEnsurer): Promise<Family> {
  const first = (await client.listFamilies())[0];
  if (first) return first;
  return client.createFamily({ name: DEFAULT_FAMILY_NAME });
}
