import { describe, expect, it, vi } from 'vitest';

import {
  classifyChooseLocationFailure,
  describeChooseLocationFailure,
  runLocationPicker,
  type LocationPickerDeps,
} from '../locationPicker';

const picked = { name: '大雁塔', latitude: 34.2186, longitude: 108.9641 };

function makeDeps(overrides: Partial<LocationPickerDeps> = {}): LocationPickerDeps {
  return {
    isWeapp: true,
    isPrivacyApiAvailable: () => true,
    requirePrivacyAuthorize: vi.fn(async () => undefined),
    getSetting: vi.fn(async () => ({ authSetting: { 'scope.userLocation': true } })),
    authorize: vi.fn(async () => ({})),
    chooseLocation: vi.fn(async () => picked),
    ...overrides,
  };
}

describe('classifyChooseLocationFailure', () => {
  it('用户主动取消单独归类，不应弹错误提示', () => {
    expect(classifyChooseLocationFailure('chooseLocation:fail cancel')).toBe('cancelled');
    expect(classifyChooseLocationFailure('chooseLocation:cancel')).toBe('cancelled');
  });

  it('隐私协议未声明 / 未同意归类为 privacy', () => {
    expect(
      classifyChooseLocationFailure(
        'chooseLocation:fail api scope is not declared in the privacy agreement',
      ),
    ).toBe('privacy');
    expect(
      classifyChooseLocationFailure('chooseLocation:fail privacy permission is not authorized'),
    ).toBe('privacy');
  });

  it('定位权限被拒归类为 auth', () => {
    expect(classifyChooseLocationFailure('chooseLocation:fail auth deny')).toBe('auth');
    expect(classifyChooseLocationFailure('authorize:fail auth denied')).toBe('auth');
    expect(classifyChooseLocationFailure('chooseLocation:fail system permission denied')).toBe(
      'auth',
    );
  });

  it('API 不存在归类为 unsupported', () => {
    expect(classifyChooseLocationFailure('Taro.chooseLocation is not a function')).toBe(
      'unsupported',
    );
    expect(classifyChooseLocationFailure('chooseLocation is not support')).toBe('unsupported');
  });

  it('无法识别的错误归类为 unknown，保留原文供排查', () => {
    expect(classifyChooseLocationFailure('chooseLocation:fail something else')).toBe('unknown');
    expect(classifyChooseLocationFailure('')).toBe('unknown');
  });
});

describe('describeChooseLocationFailure', () => {
  it('取消时返回空串（调用方不弹 toast）', () => {
    expect(describeChooseLocationFailure('cancelled', 'chooseLocation:fail cancel')).toBe('');
  });

  it('隐私类给出公众平台配置指引，且不再谎报「环境不支持」', () => {
    const msg = describeChooseLocationFailure('privacy', 'privacy permission is not authorized');
    expect(msg).toContain('隐私保护指引');
    expect(msg).not.toContain('不支持地图选点');
  });

  it('权限类给出开启定位权限的指引', () => {
    expect(describeChooseLocationFailure('auth', 'auth deny')).toContain('定位权限');
  });

  it('不支持类说明端差异并指向手动填写', () => {
    const msg = describeChooseLocationFailure('unsupported', 'is not a function');
    expect(msg).toContain('小程序');
    expect(msg).toContain('手动');
  });

  it('未知错误携带原始 errMsg，便于定位真实原因', () => {
    expect(
      describeChooseLocationFailure('unknown', 'chooseLocation:fail something else'),
    ).toContain('something else');
  });
});

describe('runLocationPicker', () => {
  it('H5 端不调用 chooseLocation，直接返回 unsupported', async () => {
    const deps = makeDeps({ isWeapp: false });
    const result = await runLocationPicker(deps);
    expect(result).toEqual({
      ok: false,
      kind: 'unsupported',
      errMsg: 'h5 has no chooseLocation runtime',
    });
    expect(deps.chooseLocation).not.toHaveBeenCalled();
    expect(deps.getSetting).not.toHaveBeenCalled();
  });

  it('小程序端按 隐私授权 → 定位权限 → 选点 的顺序执行', async () => {
    const deps = makeDeps();
    const result = await runLocationPicker(deps);
    expect(result).toEqual({
      ok: true,
      name: picked.name,
      lat: picked.latitude,
      lng: picked.longitude,
    });
    expect(deps.requirePrivacyAuthorize).toHaveBeenCalledTimes(1);
    expect(deps.getSetting).toHaveBeenCalledTimes(1);
    expect(deps.chooseLocation).toHaveBeenCalledTimes(1);
  });

  it('未授权 scope.userLocation 时先申请授权再选点', async () => {
    const deps = makeDeps({
      getSetting: vi.fn(async () => ({ authSetting: { 'scope.userLocation': false } })),
    });
    const result = await runLocationPicker(deps);
    expect(result.ok).toBe(true);
    expect(deps.authorize).toHaveBeenCalledWith('scope.userLocation');
    expect(deps.chooseLocation).toHaveBeenCalledTimes(1);
  });

  it('授权被拒时不调用 chooseLocation，返回 auth 分类', async () => {
    const deps = makeDeps({
      getSetting: vi.fn(async () => ({ authSetting: {} })),
      authorize: vi.fn(async () => {
        throw new Error('authorize:fail auth denied');
      }),
    });
    const result = await runLocationPicker(deps);
    expect(result).toEqual({ ok: false, kind: 'auth', errMsg: 'authorize:fail auth denied' });
    expect(deps.chooseLocation).not.toHaveBeenCalled();
  });

  it('老基础库无隐私 API 时跳过该步，不影响选点', async () => {
    const deps = makeDeps({ isPrivacyApiAvailable: () => false });
    const result = await runLocationPicker(deps);
    expect(result.ok).toBe(true);
    expect(deps.requirePrivacyAuthorize).not.toHaveBeenCalled();
    expect(deps.chooseLocation).toHaveBeenCalledTimes(1);
  });

  it('选点失败按 errMsg 分类返回，不吞异常', async () => {
    const deps = makeDeps({
      chooseLocation: vi.fn(async () => {
        throw new Error('chooseLocation:fail privacy permission is not authorized');
      }),
    });
    const result = await runLocationPicker(deps);
    expect(result).toEqual({
      ok: false,
      kind: 'privacy',
      errMsg: 'chooseLocation:fail privacy permission is not authorized',
    });
  });
});
