/**
 * 行程安排的「地图选点」编排层（2026-11-19 修复）。
 * ============================================================================
 * 背景：此前 ItineraryForm 直接 `await Taro.chooseLocation({})` 并用一个无差别
 * catch 把「用户取消 / 隐私协议未声明 / 定位权限被拒 / H5 无实现 / 代码异常」
 * 全部折叠成「当前环境不支持地图选点」，既误导用户也掩盖真实失败原因。
 *
 * 这层只做编排与错误分类，不依赖 Taro —— 端能力由调用方注入，因此 H5 与小程序
 * 共用同一套判定，且可以在 vitest 里真实驱动，不必等微信开发者工具。
 *
 * 微信侧前置（缺一不可，见 app.config.ts 的 requiredPrivateInfos 注释）：
 *   1. app.json 声明 requiredPrivateInfos: ['chooseLocation']
 *   2. 微信公众平台 → 用户隐私保护指引 → 勾选「收集你选择的位置信息」并填写用途
 *   3. 用户同意隐私协议（requirePrivacyAuthorize）
 *   4. scope.userLocation 定位授权（getSetting / authorize）
 */

export type ChooseLocationFailure = 'cancelled' | 'privacy' | 'auth' | 'unsupported' | 'unknown';

export interface LocationPickerDeps {
  /** 是否微信小程序端；H5 端 Taro 4.3 未提供 chooseLocation 的 runtime 实现 */
  isWeapp: boolean;
  /** 基础库是否提供隐私授权 API（老基础库需跳过，不能因此阻断选点） */
  isPrivacyApiAvailable: () => boolean;
  /** 触发隐私协议授权；由调用方把回调式 API 包装为 Promise */
  requirePrivacyAuthorize: () => Promise<void>;
  getSetting: () => Promise<{ authSetting: Record<string, boolean | undefined> }>;
  authorize: (scope: string) => Promise<unknown>;
  chooseLocation: () => Promise<{ name: string; latitude: number; longitude: number }>;
}

export type LocationPickerResult =
  | { ok: true; name: string; lat: number; lng: number }
  | { ok: false; kind: ChooseLocationFailure; errMsg: string };

/** 把 Error / { errMsg } / string 三种失败形态归一为可分类的文本 */
function readErrMsg(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  if (typeof e === 'object' && e !== null && 'errMsg' in e) {
    const value: unknown = e.errMsg;
    if (typeof value === 'string') return value;
  }
  return 'unknown error';
}

/**
 * 按微信返回的 errMsg 分类。顺序不可调换：
 * "privacy permission is not authorized" 同时含 permission 与 authorize，
 * 必须先判 privacy，否则会被误判成权限问题。
 */
export function classifyChooseLocationFailure(errMsg: string): ChooseLocationFailure {
  const msg = errMsg.toLowerCase();
  if (msg.includes('cancel')) return 'cancelled';
  if (msg.includes('privacy') || msg.includes('not declared in the privacy agreement')) {
    return 'privacy';
  }
  if (
    msg.includes('auth deny') ||
    msg.includes('auth denied') ||
    msg.includes('authorize:fail') ||
    msg.includes('scope.userlocation') ||
    msg.includes('permission denied') ||
    msg.includes('location permission')
  ) {
    return 'auth';
  }
  if (
    msg.includes('not support') ||
    msg.includes('is not a function') ||
    msg.includes('not implemented')
  ) {
    return 'unsupported';
  }
  return 'unknown';
}

/** 分类 → 用户可行动的提示；取消时返回空串，由调用方跳过 toast */
export function describeChooseLocationFailure(kind: ChooseLocationFailure, errMsg: string): string {
  switch (kind) {
    case 'cancelled':
      return '';
    case 'privacy':
      return '需在微信公众平台配置「用户隐私保护指引」并勾选位置信息，同意后才能选点';
    case 'auth':
      return '请开启定位权限后重试（小程序设置页 → 位置信息）';
    case 'unsupported':
      return '当前网页暂不支持地图选点，请手动填写地点；小程序内可地图选点';
    case 'unknown':
      return `选点失败：${errMsg.slice(0, 40)}`;
  }
}

/**
 * 按端分流执行前置校验再选点。任何失败都带分类与原始 errMsg 返回，
 * 调用方只负责写 state 与弹 toast，不再自行解释错误。
 */
export async function runLocationPicker(deps: LocationPickerDeps): Promise<LocationPickerResult> {
  // H5：Taro 4.3 的 plugin-platform-h5 只在 definition.json 声明该 API，
  // 没有 runtime 实现，调用必然 reject。不再假装调用，直接给可行动的降级口径。
  if (!deps.isWeapp) {
    return { ok: false, kind: 'unsupported', errMsg: 'h5 has no chooseLocation runtime' };
  }

  // 隐私协议：基础库 2.32.3+ 才提供，老版本跳过（chooseLocation 仍可自行弹授权）。
  if (deps.isPrivacyApiAvailable()) {
    try {
      await deps.requirePrivacyAuthorize();
    } catch (e) {
      const errMsg = readErrMsg(e);
      return { ok: false, kind: classifyChooseLocationFailure(errMsg), errMsg };
    }
  }

  // 定位授权：已授权直接跳过；未授权或授权记录缺失时先申请。
  // getSetting 本身失败不阻断——让 chooseLocation 走微信自身的授权弹窗兜底。
  try {
    const setting = await deps.getSetting();
    if (setting.authSetting['scope.userLocation'] !== true) {
      await deps.authorize('scope.userLocation');
    }
  } catch (e) {
    const errMsg = readErrMsg(e);
    const kind = classifyChooseLocationFailure(errMsg);
    if (kind !== 'unknown' && kind !== 'cancelled') {
      return { ok: false, kind, errMsg };
    }
  }

  try {
    const res = await deps.chooseLocation();
    return { ok: true, name: res.name, lat: res.latitude, lng: res.longitude };
  } catch (e) {
    const errMsg = readErrMsg(e);
    return { ok: false, kind: classifyChooseLocationFailure(errMsg), errMsg };
  }
}
