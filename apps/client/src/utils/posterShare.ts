/**
 * 行程长图「保存 / 转发」失败文案分类（纯逻辑，可单测）
 * ============================================================================
 * 为什么单独抽出来（2026-12-02 反馈 #13：长图生成后保存/转发失败）：
 *   · 小程序 reject 值形如 `{ errMsg: 'saveImageToPhotosAlbum:fail auth deny' }`，
 *     H5 上是 `Error`，两端原始文案不一致；
 *   · 用户看到的不该是 API 名，而该是「发生了什么 + 下一步怎么做」；
 *   · 「用户自己取消」和「真的失败」必须分开 —— 取消弹红字是纯噪音。
 * 视图层只做分支动作（引导去设置 / 换成保存 / 直接提示），文案与判定留在这里测。
 */

/** 从 Taro / wx 的 reject 值里尽力取出原始错误文案（两端格式不一） */
export function errorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err !== null && typeof err === 'object') {
    const anyErr = err as { errMsg?: unknown; message?: unknown };
    if (typeof anyErr.errMsg === 'string') return anyErr.errMsg;
    if (typeof anyErr.message === 'string') return anyErr.message;
  }
  return '';
}

/** 用户在系统面板 / 授权弹窗里主动取消：不是故障，不该报错 */
export function isUserCancel(err: unknown): boolean {
  return /cancel/i.test(errorText(err));
}

/**
 * 小程序后台「用户隐私保护指引」没声明「相册（仅写入）」时，真机报：
 * `saveImageToPhotosAlbum:fail api scope is not declared in the privacy agreement`
 * 这不是用户去手机设置里能解决的，提示必须换一种说法。
 */
export function isPrivacyScopeMissing(err: unknown): boolean {
  const text = errorText(err).toLowerCase();
  return text.includes('privacy') || text.includes('scope is not declared');
}

/** 相册写入权限被拒（含此前拒绝过、微信不再弹授权框的情况） */
export function isAlbumAuthDenied(err: unknown): boolean {
  const text = errorText(err).toLowerCase();
  return (
    text.includes('auth deny') ||
    text.includes('auth denied') ||
    text.includes('authorize') ||
    text.includes('permission') ||
    text.includes('权限')
  );
}

/**
 * 保存到相册失败的提示。
 * 「权限被拒」有明确的下一步（去设置），由视图层弹「去设置」确认框；
 * 这里只给弹窗正文，避免把长句塞进会被截断的 toast。
 */
export function albumSaveFailureText(err: unknown): string {
  if (isUserCancel(err)) return '已取消保存';
  if (isPrivacyScopeMissing(err)) {
    return '微信还没给这个功能开放相册权限，长图暂时存不进相册，可以先截屏保存。';
  }
  if (isAlbumAuthDenied(err)) {
    return '保存长图需要允许访问相册。点「去设置」，把相册权限打开后就能保存了。';
  }
  return '保存没有成功，请稍后重试。';
}

/** 转发失败的提示（用户取消由调用方静默处理，不在这里报错） */
export function shareFailureText(err: unknown): string {
  if (isUserCancel(err)) return '';
  return '转发没有成功，可以重试，或先把长图保存到相册再从相册转发给好友。';
}

/**
 * 长图导出（画布转图片）失败的提示。
 * canvasToTempFilePath / toDataURL 这类技术词不往用户面前抛。
 */
export function exportFailureText(): string {
  return '长图没有生成成功，请点「重新生成」再试一次。';
}
