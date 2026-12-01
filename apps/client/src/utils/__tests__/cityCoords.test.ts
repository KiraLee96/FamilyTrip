import { describe, expect, it } from 'vitest';

import { DEFAULT_CENTER, resolveCityCenter } from '../cityCoords';

describe('resolveCityCenter', () => {
  it('精确匹配城市名', () => {
    expect(resolveCityCenter('青岛')).toEqual({ lat: 36.0671, lng: 120.3826 });
    expect(resolveCityCenter('西安')).toEqual({ lat: 34.3416, lng: 108.9398 });
  });

  it('剥离行政后缀后再匹配', () => {
    expect(resolveCityCenter('大理白族自治州')).toEqual({ lat: 25.6065, lng: 100.2676 });
    expect(resolveCityCenter('香格里拉市')).toEqual({ lat: 27.8253, lng: 99.7065 });
    expect(resolveCityCenter('云南省')).toEqual({ lat: 25.0389, lng: 102.7183 });
  });

  it('多目的地按顺序取第一个可识别的', () => {
    expect(resolveCityCenter('大理·丽江·香格里拉')).toEqual({
      lat: 25.6065,
      lng: 100.2676,
    });
    expect(resolveCityCenter('火星/青岛')).toEqual({ lat: 36.0671, lng: 120.3826 });
  });

  it('识别不出时返回 undefined（由调用方兜底，不编造坐标）', () => {
    expect(resolveCityCenter('')).toBeUndefined();
    expect(resolveCityCenter(undefined)).toBeUndefined();
    expect(resolveCityCenter('某个不存在的地名')).toBeUndefined();
  });

  it('默认中心是北京', () => {
    expect(DEFAULT_CENTER).toEqual({ lat: 39.9042, lng: 116.4074 });
  });
});
