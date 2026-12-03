/**
 * 长图保存 / 转发失败文案单测
 * ============================================================================
 * 为什么测这个：真机上相册权限被拒、隐私指引没声明、用户取消这三类失败
 * 混在同一个 catch 里，改文案/改判定时很容易把「取消」也当成故障报红。
 * 这里把两端的错误形状（wx 的 `{ errMsg }` 与 H5 的 `Error`）都锁住。
 */

import { describe, expect, it } from 'vitest';

import {
  albumSaveFailureText,
  errorText,
  exportFailureText,
  isAlbumAuthDenied,
  isPrivacyScopeMissing,
  isUserCancel,
  shareFailureText,
} from '../posterShare';

describe('errorText', () => {
  it('取 wx / Taro reject 值的 errMsg', () => {
    expect(errorText({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' })).toBe(
      'saveImageToPhotosAlbum:fail auth deny',
    );
  });

  it('取 Error.message，字符串原样返回', () => {
    expect(errorText(new Error('boom'))).toBe('boom');
    expect(errorText('plain')).toBe('plain');
  });

  it('取不到时返回空串，不抛错', () => {
    expect(errorText(undefined)).toBe('');
    expect(errorText(null)).toBe('');
    expect(errorText(42)).toBe('');
    expect(errorText({})).toBe('');
  });
});

describe('失败分类', () => {
  it('用户取消与真正的失败分开', () => {
    expect(isUserCancel({ errMsg: 'showShareImageMenu:fail cancel' })).toBe(true);
    expect(isUserCancel({ errMsg: 'showShareImageMenu:fail system error' })).toBe(false);
  });

  it('相册权限被拒', () => {
    expect(isAlbumAuthDenied({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' })).toBe(true);
    expect(isAlbumAuthDenied({ errMsg: 'saveImageToPhotosAlbum:fail:authorize no response' })).toBe(
      true,
    );
    expect(isAlbumAuthDenied({ errMsg: 'saveImageToPhotosAlbum:fail system error' })).toBe(false);
  });

  it('隐私指引未声明相册权限：不能引导去手机设置', () => {
    const err = {
      errMsg: 'saveImageToPhotosAlbum:fail api scope is not declared in the privacy agreement',
    };
    expect(isPrivacyScopeMissing(err)).toBe(true);
    // 隐私指引缺失不是「手机权限被拒」，两条分支不能互相串
    expect(isAlbumAuthDenied(err)).toBe(false);
  });
});

describe('提示文案', () => {
  it('权限被拒给「去设置」的下一步，而不是「请重试」', () => {
    const text = albumSaveFailureText({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' });
    expect(text).toContain('去设置');
    expect(text).toContain('相册');
    expect(text).not.toContain('errMsg');
  });

  it('隐私指引未声明时说明可以先截屏，不误导用户去设置', () => {
    const text = albumSaveFailureText({
      errMsg: 'saveImageToPhotosAlbum:fail api scope is not declared in the privacy agreement',
    });
    expect(text).toContain('截屏');
    expect(text).not.toContain('去设置');
  });

  it('未知失败也有明确提示（不再是「无响应」）', () => {
    expect(albumSaveFailureText({ errMsg: 'fail system error' })).toContain('请稍后重试');
  });

  it('取消保存只说已取消', () => {
    expect(albumSaveFailureText({ errMsg: 'saveImageToPhotosAlbum:fail cancel' })).toBe(
      '已取消保存',
    );
  });

  it('转发失败给保存兜底；取消时文案为空（调用方静默）', () => {
    expect(shareFailureText({ errMsg: 'showShareImageMenu:fail system error' })).toContain(
      '保存到相册',
    );
    expect(shareFailureText({ errMsg: 'showShareImageMenu:fail cancel' })).toBe('');
  });

  it('生成失败不暴露 canvas 技术词', () => {
    const text = exportFailureText();
    expect(text).toContain('重新生成');
    expect(text.toLowerCase()).not.toContain('canvas');
  });
});
