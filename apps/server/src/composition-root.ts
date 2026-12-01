/**
 * 组合根（composition root）
 * ============================================================================
 * 唯一把「基础设施」和「业务域」装配到一起的地方。
 *
 * 装配顺序（顺序有依赖，不可乱）：
 *   ① 数据驱动                —— `options.driver` 显式注入；缺省用内存实现
 *   ② createChainDeps          —— 8 段链所需 7 个函数
 *   ③ createDomainContext      —— 域级读 / 写 / 软删句柄
 *   ④ 各 create<Domain>()      —— 15 个域的 routes + service
 *   ⑤ createDispatcher(routes) —— 汇总所有路由
 *
 * ⚠️ `buildApp` 是**纯同步装配函数**，不做 I/O。生产入口
 *    （`main.ts`）负责先经 `resolveAppDriver()` 选取驱动再注入 ——
 *    驱动选取含「生产无 DATABASE_URL 拒绝启动」的 fail-fast，
 *    那是异步且需要读环境的，放在入口而非此处。
 *
 * 🔴 为什么域只依赖接口：
 *   `TableDriver` / `TxClient` 都是接口。换成 Prisma 适配器时，
 *   本文件只改 ① 一行，14 个域零改动 —— 这是可替换性的验证点。
 *
 * 🔴 为什么在这里 fail-fast：
 *   权限矩阵格数、FX 授权源、JWT 密钥都在这里一次性校验。
 *   启动期炸掉 > 运行期出 500。
 */

import { createChainDeps, signToken, type IdentityDeps } from './common/middleware/chain-deps.js';
import {
  createDispatcher,
  type RawRequest,
  type RouteSpec,
} from './common/middleware/dispatcher.js';
import type { ChainResult } from './common/middleware/chain.js';
import { MemoryTableDriver } from './common/db/table-client.js';
import type { TableDriver } from './common/db/table-client.js';
import { assertMatrixSize } from './common/auth/require-access.js';
import { loadAuthorizedSources } from './common/fx/rate-tier.js';
import { assertFxSourceConfigured, type FxRateSource } from './common/fx/source-guard.js';
import { createDomainContext, type DomainContext } from './domains/domain-context.js';
import type { DriverTxRunner } from './common/db/table-client.js';

import { createAuthDomain } from './domains/auth/auth.controller.js';
import type { WechatCodeExchanger } from './domains/auth/auth.service.js';
import { createFamilyDomain } from './domains/family/family.controller.js';
import { createWishDomain } from './domains/wish/wish.controller.js';
import { createTripDomain } from './domains/trip/trip.controller.js';
import { createHolidayDomain } from './domains/holiday/holiday.controller.js';
import { createItemSyncDomain } from './domains/item-sync/item-sync.controller.js';
import { createExpenseDomain } from './domains/expense/expense.controller.js';
import { createChecklistDomain } from './domains/checklist/checklist.controller.js';
import { createItineraryDomain } from './domains/itinerary/itinerary.controller.js';
import { createBookingDomain } from './domains/booking/booking.controller.js';
import { createItemDomain } from './domains/item/item.controller.js';
import { createOutfitDomain } from './domains/outfit/outfit.controller.js';
import { createNotifyDomain } from './domains/notify/notify.controller.js';
import { createMediaDomain } from './domains/media/media.controller.js';
import { createFxDomain } from './domains/fx/fx.controller.js';
import { createMemoryDomain } from './domains/memory/memory.controller.js';
import { createAnalyticsDomain } from './domains/analytics/analytics.controller.js';
import { createHash } from 'node:crypto';
import { InMemoryIdempotencyStore } from './common/idempotency/idempotency.js';
import { resolveMediaStorage, type ResolvedMediaStorage } from './common/object-storage/index.js';
import { FieldCryptoService } from './common/crypto/field-crypto-service.js';
import { KeyState, type DekMaterial, type KmsClient } from './common/crypto/dek-store.js';
import { readAutoFinishConfig, type AutoFinishConfig } from './common/scheduler/auto-finish.js';

/**
 * 微信 code 换 openid 的适配接口 —— **单一事实源在 auth 域**
 * （`domains/auth/auth.service.ts`，AuthService 是消费方）。
 *
 * 🔴 本文件此前有一份重复声明，且与域接口漂移（`unionId` vs `unionid`、
 *    是否允许返回 null）—— 真实 exchanger 因此装不进组合根。现统一为域定义，
 *    此处仅再导出，保持 `import { WechatCodeExchanger } from './composition-root.js'`
 *    的既有引用方式不变。
 */
export type { WechatCodeExchanger };

export interface BuildAppOptions {
  /**
   * 数据驱动；缺省用内存驱动（无 MySQL / Prisma 也能跑通全链路）。
   *
   * 🔴 生产入口必须显式注入 Prisma 驱动，见 `common/db/resolve-driver.ts`
   *    （它在缺 `DATABASE_URL` 的生产环境下会拒绝启动，避免静默跑内存库）。
   */
  driver?: TableDriver & DriverTxRunner;
  /** access token 密钥（生产从 KMS / 环境变量注入） */
  tokenSecret?: string;
  ttlSeconds?: number;
  wechat?: WechatCodeExchanger;
  /** 合规授权汇率源 */
  fxSource?: FxRateSource;
  /** KMS 客户端（字段级加密；缺省用内存 KMS） */
  kms?: KmsClient;
  /** 对象存储预签名 */
  signUpload?: Parameters<typeof createMediaDomain>[0]['signUpload'];
  fetchObject?: Parameters<typeof createMediaDomain>[0]['fetchObject'];
  putObject?: Parameters<typeof createMediaDomain>[0]['putObject'];
  processor?: Parameters<typeof createMediaDomain>[0]['processor'];
  allowedMimePrefixes?: readonly string[];
  /** 媒体公网访问基址（方案 A） */
  mediaPublicBaseUrl?: string;
  /**
   * D-2026-10-26-04：媒体存储装配结果（缺省从环境变量解析）。
   * 测试可注入一个指向临时目录的 `LocalDiskStorage`，把
   * 「presign → 上传 → 回读 → confirm → list.url 可访问」整条链路跑真。
   */
  mediaStorage?: ResolvedMediaStorage;
  defaultTimezone?: string;
  auditRetentionDays?: number;
  now?: () => Date;
  /**
   * D-2026-10-26-02 P0-1：过期行程自动完结。
   * 缺省从环境变量解析（`readAutoFinishConfig`）；测试可局部覆盖，
   * 例如 `buildApp({ autoFinish: { lazyOnRead: false } })` 验「开关关闭后读路径不改状态」。
   */
  autoFinish?: Partial<AutoFinishConfig>;
}

export interface BuiltApp {
  dispatch(req: RawRequest): Promise<ChainResult>;
  routes: RouteSpec<never, unknown>[];
  driver: TableDriver & DriverTxRunner;
  ctx: DomainContext;
  tokenSecret: string;
  /** 测试用：直接签一个 token */
  issueToken(userId: bigint): string;
  /** 服务实例（测试可直接调用，绕过 HTTP） */
  services: Record<string, unknown>;
  /**
   * D-2026-10-26-04：媒体存储装配结果。
   * `main.ts` 据 `mountRoutes` 决定是否挂收单/回读端点；
   * 测试据 `storage` 断言字节确实落盘、`publicBaseUrl` 与 list.url 同源。
   */
  mediaStorage: ResolvedMediaStorage;
}

export const DEFAULT_DEV_SECRET = 'dev-only-secret-change-me';

/**
 * 进程级驱动登记位。
 *
 * 🔴 为什么需要它（而不是让 NestJS 工厂直接 `buildApp({ driver })`）：
 *    `CompositionModule` 用的是 `useFactory: () => buildApp()`，工厂签名不带
 *    参数，容器也不该知道驱动细节。而驱动选取是**异步**的（要读环境 + 惰性
 *    加载 Prisma）。所以采用「入口先登记、工厂再取用」的两步式。
 *
 * ⚠️ 只在**进程启动时**写一次；测试里刻意不用它（测试直接 `buildApp({driver})`），
 *    以免用例之间通过全局状态互相污染。
 */
let registeredDriver: (TableDriver & DriverTxRunner) | undefined;

/** 由生产入口（`main.ts`）调用，登记进程级驱动 */
export function installAppDriver(driver: TableDriver & DriverTxRunner): void {
  registeredDriver = driver;
}

/** 仅供测试清理全局状态 */
export function clearInstalledAppDriver(): void {
  registeredDriver = undefined;
}

/**
 * 进程级微信 exchanger 登记位（与驱动同模式）。
 *
 * 🔴 生产必须经 `main.ts` 的 `resolveWechatExchanger(env)` 登记真实 exchanger；
 *    未登记时组合根回落 `stubWechat()`（openid = code）—— 那是开发/测试专用，
 *    生产下每次登录都会生成新用户（"我的"页永远显示默认值的根因）。
 */
let registeredWechat: WechatCodeExchanger | undefined;

/**
 * 由生产入口（`main.ts`）调用，登记进程级微信 exchanger。
 * 传 `undefined`（开发/测试未配置微信凭证时）＝ 显式回落 `stubWechat`。
 */
export function installWechatExchanger(wechat: WechatCodeExchanger | undefined): void {
  registeredWechat = wechat;
}

/** 仅供测试清理全局状态 */
export function clearInstalledWechatExchanger(): void {
  registeredWechat = undefined;
}

/**
 * 进程级汇率源登记位（与驱动 / 微信 exchanger 同模式）。
 *
 * 🔴 为什么不能省掉这层：
 *    `CompositionModule` 的工厂签名是 `() => buildApp()`，带不了参数；
 *    而汇率源要在 `main.ts` 里先做环境判定（生产禁注入）再交给组合根。
 *    没有登记位，`buildApp()` 永远拿不到 `options.fxSource`，M3 的 fail-fast
 *    会一直把「未注入任何源」当成既成事实。
 *
 * ⚠️ 生产环境 `main.ts` 不会登记公开源 —— 登记 `undefined` 是显式回落
 *    `devFallbackSource`，让开发自测不因缺源而全盘不可用。
 */
let registeredFxSource: FxRateSource | undefined;

/** 由 `main.ts` 调用，登记进程级汇率源；传 `undefined` = 显式无源 */
export function installFxSource(source: FxRateSource | undefined): void {
  registeredFxSource = source;
}

/** 仅供测试清理全局状态 */
export function clearInstalledFxSource(): void {
  registeredFxSource = undefined;
}

/**
 * 进程级 JWT 签名密钥登记位（与驱动同模式）。
 *
 * 🔴 `DEFAULT_DEV_SECRET` 是源码里的公开常量，生产用它等于允许任何人
 *    伪造任意用户的令牌 —— 因此生产入口必须显式登记（缺省拒绝启动）。
 */
let registeredTokenSecret: string | undefined;

/** 由生产入口（`main.ts`）调用，登记进程级 JWT 签名密钥 */
export function installTokenSecret(secret: string): void {
  registeredTokenSecret = secret;
}

/** 仅供测试清理全局状态 */
export function clearInstalledTokenSecret(): void {
  registeredTokenSecret = undefined;
}

/**
 * 装配整个后端。
 *
 * ⛔ 不做任何 I/O（不连库、不拉汇率）—— 只构造对象图。
 *    这样单测可以毫秒级起一个全功能 app。
 */
export function buildApp(options: BuildAppOptions = {}): BuiltApp {
  // ① 启动期断言：权限矩阵必须完整（78 格）
  assertMatrixSize();

  // ② 授权源白名单（红线 R7）
  loadAuthorizedSources(process.env);

  // ③ M3 fail-fast：生产无合规源直接拒绝启动
  //    解析优先级：显式入参（测试 / 多实例） > 进程登记位（`main.ts` 注入）
  const fxSource = options.fxSource ?? registeredFxSource;
  assertFxSourceConfigured({
    nodeEnv: process.env.NODE_ENV ?? 'development',
    sources: fxSource !== undefined ? [fxSource] : [],
  });

  const driver = options.driver ?? registeredDriver ?? new MemoryTableDriver();
  const tokenSecret = options.tokenSecret ?? registeredTokenSecret ?? DEFAULT_DEV_SECRET;
  const retentionDays = options.auditRetentionDays ?? 365;
  // D-2026-10-15-01：媒体公网基址唯一来源 —— media 域与 itinerary 域共用，
  // 保证 image 块 url 解析与 media list/confirm 是同一环境变量、同一拼接方式。
  //
  // D-2026-10-26-04：媒体存储（对象存储 / 本地磁盘）在同一次解析里给出基址，
  // 避免「上传位指向 A 域名、回读拼 B 域名」这种必然对不上的分裂。
  const mediaStorage: ResolvedMediaStorage =
    options.mediaStorage ?? resolveMediaStorage(process.env);
  const mediaPublicBaseUrl = options.mediaPublicBaseUrl ?? mediaStorage.publicBaseUrl;

  // D-2026-10-26-02 P0-1：自动完结配置 —— 环境变量为唯一来源，测试可局部覆盖。
  // 定时器本体不在 buildApp 里启动（本函数是纯同步装配，不碰 I/O、不留句柄），
  // 由 main.ts 取到 trip service 后再挂（见 startAutoFinishScheduler）。
  const autoFinish: AutoFinishConfig = {
    ...readAutoFinishConfig(process.env),
    ...(options.autoFinish ?? {}),
  };

  // ④ 8 段链依赖
  const identityDeps: IdentityDeps = {
    driver,
    tokenSecret,
    ...(options.ttlSeconds !== undefined ? { ttlSeconds: options.ttlSeconds } : {}),
  };
  const deps = createChainDeps(identityDeps);

  // ⑤ 域上下文
  const ctx = createDomainContext({
    reader: driver,
    runner: driver,
    ...(options.now !== undefined ? { clock: options.now } : {}),
  });

  // ⑥ 字段级加密（C 组）：每个用户一个 DEK
  const kms = options.kms ?? createMemoryKms();
  const clockMs = options.now !== undefined ? () => options.now!().getTime() : Date.now;
  const cryptoFor = (userId: bigint): FieldCryptoService =>
    new FieldCryptoService(userId.toString(), kms, clockMs);

  const common = {
    ctx,
    auditRetentionDays: retentionDays,
    ...(options.now !== undefined ? { now: options.now } : {}),
  };

  // ⑦ 15 个域（含 D-2026-11-19-01 P2-2 新增的 analytics 埋点域）
  const authDomain = createAuthDomain({
    ...common,
    wechat: options.wechat ?? registeredWechat ?? stubWechat(),
    signToken: (payload) => signToken(payload, tokenSecret),
    tokenTtlSeconds: options.ttlSeconds ?? 7 * 24 * 3600,
    ...(options.defaultTimezone !== undefined ? { defaultTimezone: options.defaultTimezone } : {}),
  });

  const familyDomain = createFamilyDomain(common);
  const wishDomain = createWishDomain(common);
  const tripDomain = createTripDomain({
    ...common,
    autoFinish: {
      // 🔴 总开关管住全部入口：`AUTO_FINISH_ENABLED=false` 必须是「一处关掉、
      //    三条入口（定时器 / 读路径惰性流转 / 手工 finish）全停」——
      //    否则回滚时读路径还在偷偷改状态，回滚等于没做。
      lazyOnRead: autoFinish.enabled && autoFinish.lazyOnRead,
      batchLimit: autoFinish.batchLimit,
    },
  });
  const holidayDomain = createHolidayDomain(common);
  const itemSyncDomain = createItemSyncDomain(common);
  const expenseDomain = createExpenseDomain({
    ...common,
    resolveRate: async ({ base, quote, tier, date }) => {
      // 由 fx 域统一取数（含缓存 / 落库 / 授权源校验），避免两套汇率口径
      try {
        const rate = await fxDomain.service.getRate({ base, quote, tier, date });
        return { rate: rate.rate, source: rate.source };
      } catch {
        return null; // 汇率缺失 → 待补（amount_base = null），绝不 1:1 兜底
      }
    },
    // 批量导入幂等：进程内实现（pm2 fork 单实例下正确；多实例/重启即失效）
    idempotencyStore: new InMemoryIdempotencyStore(),
    // 限流时钟与全局 `now` 同源，保证单测能推进时间验「1 次/秒」
    ...(options.now !== undefined ? { clockMs: () => options.now!().getTime() } : {}),
  });
  const checklistDomain = createChecklistDomain(common);
  const itineraryDomain = createItineraryDomain({ ...common, mediaPublicBaseUrl });
  const bookingDomain = createBookingDomain({ ...common, cryptoFor });
  const itemDomain = createItemDomain(common);
  const outfitDomain = createOutfitDomain(common);
  const notifyDomain = createNotifyDomain(common);
  const mediaDomain = createMediaDomain({
    ...common,
    // D-2026-10-26-04：真实存储能力（signUpload / putObject / fetchObject）统一从这里注入。
    // 注入优先级：显式 options（测试用假实现）> 环境解析出的 driver。
    ...(options.signUpload !== undefined
      ? { signUpload: options.signUpload }
      : { signUpload: (args) => mediaStorage.storage.signUpload(args) }),
    ...(options.fetchObject !== undefined
      ? { fetchObject: options.fetchObject }
      : { fetchObject: (fileKey: string) => mediaStorage.storage.fetchObject(fileKey) }),
    ...(options.putObject !== undefined
      ? { putObject: options.putObject }
      : {
          putObject: (fileKey: string, data: Buffer, mime: string) =>
            mediaStorage.storage.putObject(fileKey, data, mime),
        }),
    ...(options.processor !== undefined ? { processor: options.processor } : {}),
    ...(options.allowedMimePrefixes !== undefined
      ? { allowedMimePrefixes: options.allowedMimePrefixes }
      : {}),
    mediaPublicBaseUrl,
  });
  const fxDomain = createFxDomain({
    ...common,
    ...(fxSource !== undefined ? { source: fxSource } : {}),
  });
  const memoryDomain = createMemoryDomain(common);
  const analyticsDomain = createAnalyticsDomain(common);

  // ⑧ 汇总路由
  const routes: RouteSpec<never, unknown>[] = [
    ...authDomain.routes,
    ...familyDomain.routes,
    ...wishDomain.routes,
    ...tripDomain.routes,
    ...holidayDomain.routes,
    ...itemSyncDomain.routes,
    ...expenseDomain.routes,
    ...checklistDomain.routes,
    ...itineraryDomain.routes,
    ...bookingDomain.routes,
    ...itemDomain.routes,
    ...outfitDomain.routes,
    ...notifyDomain.routes,
    ...mediaDomain.routes,
    ...fxDomain.routes,
    ...memoryDomain.routes,
    ...analyticsDomain.routes,
  ];

  assertNoDuplicateRoutes(routes);

  const dispatch = createDispatcher({ deps, routes });

  return {
    dispatch,
    routes,
    driver,
    ctx,
    tokenSecret,
    issueToken: (userId: bigint) =>
      signToken({ userId: userId.toString(), iat: Math.floor(Date.now() / 1000) }, tokenSecret),
    services: {
      auth: authDomain.service,
      family: familyDomain.service,
      wish: wishDomain.service,
      trip: tripDomain.service,
      holiday: holidayDomain.service,
      itemSync: itemSyncDomain.service,
      expense: expenseDomain.service,
      checklist: checklistDomain.service,
      itinerary: itineraryDomain.service,
      booking: bookingDomain.service,
      item: itemDomain.service,
      outfit: outfitDomain.service,
      notify: notifyDomain.service,
      media: mediaDomain.service,
      fx: fxDomain.service,
      memory: memoryDomain.service,
      analytics: analyticsDomain.service,
      cryptoFor,
    },
    mediaStorage,
  };
}

/**
 * 路由唯一性断言 —— 同一 `(method, path)` 注册两次会让后注册的静默失效。
 * 这是最容易在「多人并行写域」时踩的坑，故启动期直接炸。
 */
function assertNoDuplicateRoutes(routes: readonly RouteSpec<never, unknown>[]): void {
  const seen = new Map<string, string>();
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) {
      throw new Error(
        `路由重复注册：${key}（权限矩阵/派发单不允许同路径同方法两次）。已有：${seen.get(key)}`,
      );
    }
    seen.set(key, key);
  }
}

/** 开发态微信桩：openid = code（便于自测）；生产必须注入真实适配器 */
export function stubWechat(): WechatCodeExchanger {
  return {
    // 纯同步桩：接口要求 Promise，此处显式落地，避免 `async` 无 await 的空壳
    exchange(code: string): Promise<{ openid: string }> {
      if (!code) return Promise.reject(new Error('code 不得为空'));
      /**
       * 🔴 本地身份稳定性（2026-10-26）。
       *
       * 默认 `openid_${code}` 的语义是「一次登录 = 一个新用户」：微信 `wx.login`
       * 每次返回的 code 都不同，于是**每次重新登录/清缓存都换账号**，
       * 之前建的家庭、行程、昵称全部看不见。用户侧表现为
       * 「改完名字重新登录就没了」「物品清单/物品/回忆墙都是空的」
       * ——根因不是页面坏了，是换了个人（派发单 D-2026-10-26-05）。
       *
       * `DEV_WECHAT_OPENID` 一旦配置，桩就固定返回它：本地反复登录始终同一用户。
       * 只影响未配置真实微信凭证时的桩路径，生产走 `resolveWechatExchanger`，
       * 根本不会进这个函数。
       *
       * ⚠️ 切换 openid 等于换账号 —— 首次生效时旧数据看不到是预期的，重建一次即可。
       */
      const fixed = (process.env['DEV_WECHAT_OPENID'] ?? '').trim();
      if (fixed !== '') return Promise.resolve({ openid: fixed });
      return Promise.resolve({ openid: `openid_${code}` });
    },
  };
}

/**
 * 内存 KMS —— 仅测试 / 开发。
 *
 * 生产接真实 KMS；DEK 明文**绝不落库**（C 组红线）。
 * 密钥由 `sha256(userId:keyVer)` 派生 —— 稳定、可复现，便于自测；
 * ⛔ 这**不是**密码学安全的密钥派生，仅限本地。
 */
export function createMemoryKms(): KmsClient {
  const store = new Map<string, DekMaterial>();

  const load = (userId: string, keyVer: number): DekMaterial => {
    const k = `${userId}:${keyVer}`;
    let hit = store.get(k);
    if (!hit) {
      hit = {
        keyVer,
        key: createHash('sha256').update(k).digest(), // 32B
        state: KeyState.Active,
      };
      store.set(k, hit);
    }
    return hit;
  };

  return {
    // ⚠️ 以下四个是**纯同步**实现（内存 Map），但接口声明为 Promise。
    //    用 `Promise.resolve(...)` 显式包装而不是 `async` —— 它们体内没有任何
    //    await，写 `async` 会让调用方误以为存在真实异步 I/O 边界。
    generateDek(userId: string): Promise<DekMaterial> {
      const versions = [...store.keys()].filter((k) => k.startsWith(`${userId}:`)).length;
      return Promise.resolve(load(userId, versions + 1));
    },
    getDek(userId: string, keyVer: number): Promise<DekMaterial> {
      return Promise.resolve(load(userId, keyVer));
    },
    listDekVersions(userId: string): Promise<Omit<DekMaterial, 'key'>[]> {
      return Promise.resolve(
        [...store.entries()]
          .filter(([k]) => k.startsWith(`${userId}:`))
          .map(([, m]) => ({ keyVer: m.keyVer, state: m.state }))
          .sort((a, b) => a.keyVer - b.keyVer),
      );
    },
    destroyDek(userId: string, keyVer: number): Promise<void> {
      const k = `${userId}:${keyVer}`;
      const hit = store.get(k);
      if (hit) store.set(k, { ...hit, state: KeyState.Destroyed });
      return Promise.resolve();
    },
  };
}
