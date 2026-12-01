/**
 * API 入口 —— 恒走真后端
 * ============================================================================
 * 🔴 2026-11-16：移除运行时 Mock 分支。此前 `api/index.ts` 静态 import
 *    `createMockClient`，即便构建期注入了线上 API_BASE_URL，webpack 仍会把
 *    `mock.ts` 的整包演示种子（青岛看海行程等）打进 dist/common.js，
 *    线上包里长期带着假数据。现改为只依赖 `createHttpClient`，
 *    mock.ts 仅供单测直接 import，不再进入小程序产物。
 *
 * 数据源基址仍由构建期 `process.env.API_BASE_URL` 注入，见
 * `config/api-base-url.ts`；未显式设置时为线上后端。
 */

import { createHttpClient } from './http';
import type { ApiClient } from './client';

/**
 * 当前使用的数据源（界面右上角显示）。
 * 类型保留 'mock' | 'http' 以兼容既有分支判断；值恒为 'http'。
 */
export const DATA_SOURCE: 'mock' | 'http' = 'http';

export const api: ApiClient = createHttpClient();

export { ApiError, type ApiClient } from './client';
export * from './types';
