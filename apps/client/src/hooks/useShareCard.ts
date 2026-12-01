/**
 * 页面级转发卡片注册（统一兜底）
 * ============================================================================
 * 微信小程序的规则：一个页面**必须**在顶层注册 onShareAppMessage（Taro 里即
 * Taro.useShareAppMessage），右上角「··· → 转发」才是可点的、页面内
 * <Button openType="share"> 点了才会弹出转发面板。没注册的页面转发菜单是灰的，
 * 表现就是「分享按钮点了没反应」。
 *
 * 本 hook 把这件事收敛成一行，避免每个页面各写一份默认卡片。
 * 约定：
 *   · 必须在页面组件顶层、任何 early return 之前调用（hook 规则）；
 *   · 已在自己页面里写了带业务参数的 useShareAppMessage 的（ProfilePage /
 *     TripCreatePage / TripManagePage）不要再用本 hook，避免重复注册覆盖；
 *   · H5 端 Taro 的 useShareAppMessage 是空操作，无副作用。
 */

import Taro from '@tarojs/taro';

const DEFAULT_TITLE = '旅行管家AllInOne';
const DEFAULT_PATH = '/pages/HomePage';

export interface ShareCard {
  title: string;
  path: string;
}

/**
 * @param card 可选：静态方法返回动态卡片（如带邀请码 / 行程 id）。
 *             传入时用返回值，否则用默认卡片（应用名 + 首页）。
 */
export function useShareCard(card?: () => ShareCard): void {
  Taro.useShareAppMessage(() => (card ? card() : { title: DEFAULT_TITLE, path: DEFAULT_PATH }));
}
