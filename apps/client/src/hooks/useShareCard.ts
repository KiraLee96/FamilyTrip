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
 *
 * 🔴 2026-12-08 补充：**只调用本 hook 不足以让右上角菜单可点**。
 * Taro 在构建期按「页面源码里是否直接出现 useShareAppMessage」决定是否给页面挂
 * onShareAppMessage（见 @tarojs/plugin-framework-react 的 addConfig）；本 hook
 * 把调用包在了另一个文件里，构建期扫不到，生成的页面不会注册，菜单还是灰的
 * （TripDetailPage 的 P2 反馈就是这么来的）。用本 hook 的页面必须同时满足其一：
 *   · 在该页面源码里直接写 Taro.useShareAppMessage(...)；
 *   · 或给页面加 `XxxPage.config.ts`，导出 `enableShareAppMessage: true`
 *     （参考 pages/TripDetailPage.config.ts）。
 * 更推荐后者 + 页面内直接调用，能力与卡片内容各归其位、不会静默失效。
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
