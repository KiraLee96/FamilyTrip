/**
 * 回忆墙照片上传（#29）回归：直传失败自动中转 + 失败原因可读
 * ============================================================================
 * 用户反馈「图片直传失败：网络异常」的根因之一：小程序 `Taro.uploadFile` 失败时
 * reject 的是 `{ errMsg: 'uploadFile:fail ...' }`，**不是 Error**。旧实现
 * `e instanceof Error ? e.message : '网络异常'` 把真实原因（最常见的是小程序后台
 * 没配 uploadFile 合法域名）吞成了「网络异常」，用户和维护者都无从下手。
 *
 * 这里锁住四件事：
 *   1. 直传成功 → 不触发中转，normal 流程照旧；
 *   2. 直传在传输层被拦（域名/断网）→ 自动用 request 通道把裸字节 POST 到同一个
 *      签名上传位，成功后继续 confirm；
 *   3. 直传被服务端明确拒绝（HTTP 非 2xx）→ 不重复中转；
 *   4. 两条路都失败 → 文案带具体原因且可重试，不再是「网络异常」。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const chooseImageSpy = vi.fn();
const uploadFileSpy = vi.fn();
const requestSpy = vi.fn();
const readFileSpy = vi.fn();
const getEnvSpy = vi.fn();

vi.mock('@tarojs/taro', () => ({
  default: {
    ENV_TYPE: { WEB: 'WEB', WEAPP: 'WEAPP' },
    getEnv: (): unknown => getEnvSpy() as unknown,
    chooseImage: (...args: unknown[]): unknown => chooseImageSpy(...args) as unknown,
    uploadFile: (...args: unknown[]): unknown => uploadFileSpy(...args) as unknown,
    request: (...args: unknown[]): unknown => requestSpy(...args) as unknown,
    getFileSystemManager: (): unknown => ({ readFile: readFileSpy }),
    getFileInfo: vi.fn(),
    showActionSheet: vi.fn(),
    showToast: vi.fn(),
  },
}));

const presignUploadSpy = vi.fn();
const confirmMediaAssetSpy = vi.fn();

vi.mock('../../api', () => ({
  DATA_SOURCE: 'http',
  api: {
    presignUpload: (...args: unknown[]): unknown => presignUploadSpy(...args) as unknown,
    confirmMediaAsset: (...args: unknown[]): unknown => confirmMediaAssetSpy(...args) as unknown,
    listTrips: vi.fn(async () => []),
  },
}));

import { pickAndUploadPhotos } from '../upload';

const FILE = { path: 'wxfile://tmp_photo.jpg', size: 2048 };

const PRESIGN = {
  fileKey: 'f/10/photo.jpg',
  uploadUrl:
    'https://api.familytripallinone.cn/media-files/upload?fileKey=f%2F10%2Fphoto.jpg&exp=1&sig=x',
  headers: {},
  expiresIn: 900,
};

const ASSET = {
  id: '9001',
  url: 'https://api.familytripallinone.cn/media-files/f/10/photo.jpg',
  familyId: '10',
  tripId: null,
  ownerId: '1',
  fileKey: 'f/10/photo.jpg',
  mimeType: 'image/jpeg',
  byteSize: '2048',
  compressed: true,
  exifStripped: true,
  hadGps: false,
  storageClass: 'STANDARD',
  width: null,
  height: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
};

function stubChooseAndPresign(): void {
  chooseImageSpy.mockResolvedValueOnce({ tempFiles: [FILE] });
  presignUploadSpy.mockResolvedValueOnce(PRESIGN);
}

/** 让下一次 readFile 回调成功返回 8 字节 */
function stubReadFileOk(): void {
  readFileSpy.mockImplementationOnce(
    (opts: { success: (r: { data: ArrayBuffer }) => void }): void => {
      opts.success({ data: new ArrayBuffer(8) });
    },
  );
}

beforeEach(() => {
  chooseImageSpy.mockReset();
  uploadFileSpy.mockReset();
  requestSpy.mockReset();
  readFileSpy.mockReset();
  getEnvSpy.mockReset();
  presignUploadSpy.mockReset();
  confirmMediaAssetSpy.mockReset();
});

describe('回忆墙照片上传 · 直传失败自动中转', () => {
  it('直传成功时不走中转，照常登记资产', async () => {
    getEnvSpy.mockReturnValue('WEAPP');
    stubChooseAndPresign();
    uploadFileSpy.mockResolvedValueOnce({ statusCode: 200, data: '' });
    confirmMediaAssetSpy.mockResolvedValueOnce(ASSET);

    const out = await pickAndUploadPhotos('10');

    expect(out).toHaveLength(1);
    expect(out[0]?.localPath).toBe(FILE.path);
    expect(requestSpy).not.toHaveBeenCalled();
    expect(confirmMediaAssetSpy).toHaveBeenCalledWith({
      tripId: '10',
      fileKey: PRESIGN.fileKey,
      mimeType: 'image/jpeg',
      byteSize: FILE.size,
    });
  });

  it('直传被微信拦下时改用 request 通道把字节中转，成功后继续登记', async () => {
    getEnvSpy.mockReturnValue('WEAPP');
    stubChooseAndPresign();
    uploadFileSpy.mockRejectedValueOnce({ errMsg: 'uploadFile:fail url not in domain list' });
    stubReadFileOk();
    requestSpy.mockResolvedValueOnce({
      statusCode: 200,
      data: { code: 0, message: 'ok', data: null },
    });
    confirmMediaAssetSpy.mockResolvedValueOnce(ASSET);

    const out = await pickAndUploadPhotos();

    expect(out).toHaveLength(1);
    expect(requestSpy).toHaveBeenCalledTimes(1);
    const req = requestSpy.mock.calls[0]?.[0] as {
      url: string;
      method: string;
      header: Record<string, string>;
      data: unknown;
      timeout: number;
    };
    expect(req.url).toBe(PRESIGN.uploadUrl);
    expect(req.method).toBe('POST');
    expect(req.header['Content-Type']).toBe('image/jpeg');
    expect(req.data).toBeInstanceOf(ArrayBuffer);
    expect(confirmMediaAssetSpy).toHaveBeenCalledTimes(1);
  });

  it('直传与中转都失败时，按具体原因给可重试的人话，而不是「网络异常」', async () => {
    getEnvSpy.mockReturnValue('WEAPP');
    stubChooseAndPresign();
    uploadFileSpy.mockRejectedValueOnce({ errMsg: 'uploadFile:fail url not in domain list' });
    stubReadFileOk();
    requestSpy.mockResolvedValueOnce({
      statusCode: 403,
      data: { code: 4030, message: '上传位不可用：签名无效' },
    });

    await expect(pickAndUploadPhotos()).rejects.toThrow(
      '照片上传通道没开通，请联系维护者更新小程序',
    );
    expect(confirmMediaAssetSpy).not.toHaveBeenCalled();
  });

  it('直传被服务端明确拒绝（HTTP 非 2xx）时不重复中转', async () => {
    getEnvSpy.mockReturnValue('WEAPP');
    stubChooseAndPresign();
    uploadFileSpy.mockResolvedValueOnce({ statusCode: 413, data: '' });

    await expect(pickAndUploadPhotos()).rejects.toThrow(/上传服务出错（HTTP 413）/);
    expect(requestSpy).not.toHaveBeenCalled();
    expect(confirmMediaAssetSpy).not.toHaveBeenCalled();
  });

  it('H5 端直传失败不做中转，直接给出原因', async () => {
    getEnvSpy.mockReturnValue('WEB');
    stubChooseAndPresign();
    uploadFileSpy.mockRejectedValueOnce({ errMsg: 'uploadFile:fail timeout' });

    await expect(pickAndUploadPhotos()).rejects.toThrow('网络太慢，照片没传完，请重试');
    expect(requestSpy).not.toHaveBeenCalled();
  });
});
