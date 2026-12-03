/**
 * 导航层回归（2026-12-02）
 * ============================================================================
 * 守住三件会触发微信 `routeDone with a webviewId N is not found` 的事：
 *   1. 双击 / 事件冒泡导致的重复压栈 —— 500ms 内同一地址只放行一次；
 *   2. 页面栈撞 10 层上限 —— 栈满时改用 redirectTo 覆盖，不再压栈；
 *   3. 首个页面调用 navigateBack —— 直接忽略，不交给系统报错。
 * 另附 `replace`（覆盖当前页）的分流：tab 页走 switchTab，其余走 redirectTo。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const taro = vi.hoisted(() => ({
  navigateTo: vi.fn(),
  redirectTo: vi.fn(),
  switchTab: vi.fn(),
  navigateBack: vi.fn(),
  pages: [{ route: 'pages/HomePage' }] as Array<{ route: string }>,
}));

vi.mock('@tarojs/taro', () => ({
  default: {
    navigateTo: (opts: unknown): Promise<unknown> => {
      taro.navigateTo(opts);
      return Promise.resolve();
    },
    redirectTo: (opts: unknown): Promise<unknown> => {
      taro.redirectTo(opts);
      return Promise.resolve();
    },
    switchTab: (opts: unknown): Promise<unknown> => {
      taro.switchTab(opts);
      return Promise.resolve();
    },
    navigateBack: (opts: unknown): Promise<unknown> => {
      taro.navigateBack(opts);
      return Promise.resolve();
    },
    getCurrentPages: (): Array<{ route: string }> => taro.pages,
  },
}));

import type * as Nav from '../index';

/** 每个用例拿一份干净的模块（nav 内部有去重状态） */
async function loadNav(): Promise<typeof Nav> {
  vi.resetModules();
  return import('../index');
}

function setDepth(n: number): void {
  taro.pages = Array.from({ length: n }, (_, i) => ({ route: `pages/P${i + 1}` }));
}

beforeEach(() => {
  taro.navigateTo.mockReset();
  taro.redirectTo.mockReset();
  taro.switchTab.mockReset();
  taro.navigateBack.mockReset();
  setDepth(2);
});

describe('navigate · 压栈与前缀映射', () => {
  it('行程详情映射成带 id 的页面地址并压栈', async () => {
    const nav = await loadNav();
    nav.navigate('/trips/42');
    expect(taro.navigateTo).toHaveBeenCalledWith({ url: '/pages/TripDetailPage?id=42' });
    expect(taro.redirectTo).not.toHaveBeenCalled();
  });

  it('tab 页走 switchTab，不压栈', async () => {
    const nav = await loadNav();
    nav.navigate('/plan');
    expect(taro.switchTab).toHaveBeenCalledWith({ url: '/pages/PlanPage' });
    expect(taro.navigateTo).not.toHaveBeenCalled();
  });
});

describe('navigate · 防重复压栈（routeDone 找不到 webview 的主因）', () => {
  it('500ms 内重复点同一入口只跳一次', async () => {
    const nav = await loadNav();
    nav.navigate('/trips/42');
    nav.navigate('/trips/42');
    expect(taro.navigateTo).toHaveBeenCalledTimes(1);
  });

  it('换一个地址就不再算重复', async () => {
    const nav = await loadNav();
    nav.navigate('/trips/42');
    nav.navigate('/trips/43');
    expect(taro.navigateTo).toHaveBeenCalledTimes(2);
  });
});

describe('navigate · 栈满改用覆盖', () => {
  it('已到 10 层时用 redirectTo，不再压第 11 层', async () => {
    setDepth(10);
    const nav = await loadNav();
    nav.navigate('/trips/42');
    expect(taro.navigateTo).not.toHaveBeenCalled();
    expect(taro.redirectTo).toHaveBeenCalledWith({ url: '/pages/TripDetailPage?id=42' });
  });
});

describe('back · 首个页面不调用 navigateBack', () => {
  it('只有一页时忽略', async () => {
    setDepth(1);
    const nav = await loadNav();
    nav.back();
    expect(taro.navigateBack).not.toHaveBeenCalled();
  });

  it('有上一页时正常退栈', async () => {
    const nav = await loadNav();
    nav.back();
    expect(taro.navigateBack).toHaveBeenCalledTimes(1);
  });
});

describe('backOr · 有上一页退栈，没有才覆盖', () => {
  it('深链直达（栈只有自己）时用 fallback 覆盖', async () => {
    setDepth(1);
    const nav = await loadNav();
    nav.backOr('/trips/42');
    expect(taro.navigateBack).not.toHaveBeenCalled();
    expect(taro.redirectTo).toHaveBeenCalledWith({ url: '/pages/TripDetailPage?id=42' });
  });

  it('有上一页时退栈而不是覆盖', async () => {
    const nav = await loadNav();
    nav.backOr('/trips/42');
    expect(taro.navigateBack).toHaveBeenCalledTimes(1);
    expect(taro.redirectTo).not.toHaveBeenCalled();
  });
});

describe('replace · 覆盖当前页，不进栈', () => {
  it('普通页走 redirectTo', async () => {
    const nav = await loadNav();
    nav.replace('/trips/7');
    expect(taro.redirectTo).toHaveBeenCalledWith({ url: '/pages/TripDetailPage?id=7' });
    expect(taro.navigateTo).not.toHaveBeenCalled();
  });

  it('tab 页走 switchTab（redirectTo 不接受 tab 页）', async () => {
    const nav = await loadNav();
    nav.replace('/profile');
    expect(taro.switchTab).toHaveBeenCalledWith({ url: '/pages/ProfilePage' });
    expect(taro.redirectTo).not.toHaveBeenCalled();
  });
});
