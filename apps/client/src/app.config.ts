/**
 * Taro 应用配置 —— 页面注册 + 原生 TabBar
 * ============================================================================
 * - pages 与 nav 抽象层的路由映射一一对应（见 src/nav/index.ts）
 * - tabBar 用「纯文字」五标签，刻意不配 iconPath，避免引入 PNG 资源
 *   （小程序要求 tabBar 图标必须是本地图片，原型期不增加资源维护面；
 *    设计稿中的线性图标待图标资源就位后再补）
 * - 2026-10-14 账号管理回归：tab 顺序 = 总览 / 规划 / 行程 / 物品 / 我的。
 *   微信 tabBar 硬上限 5 个，「回忆」让位给「我的」——回忆墙 MemoryPage
 *   保留为完整页面，从总览页「最近回忆 → 回忆墙」入口进入（非 tab）。
 * - 2026-10-27 反馈④：「物品库」与「物品清单」是两个并列入口、两套权限，用户分不清。
 *   物品库的 item 表并入常备清单（家庭常备 / 我的常备两半，靠 scope 区分），
 *   同一个东西只留一个入口。
 * - 2026-10-27 反馈④第三次：「物品清单还是要作为一个 tab」——
 *   恢复为一级 tab（而不是藏进「我的」的二级 tab，那会变成页面里两个入口）。
 *   tab 顺序：总览 / 规划 / 行程 / 物品 / 我的。
 * - 视觉：米纸底 #F5F0E4 + 深绿主色 #1E5B45
 */

export default {
  pages: [
    'pages/HomePage',
    'pages/PlanPage',
    'pages/TripsPage',
    'pages/ItemsPage',
    'pages/ProfilePage',
    'pages/MemoryPage',
    'pages/WishPoolPage',
    'pages/TripDetailPage',
    'pages/TripManagePage',
    'pages/TripCreatePage',
    'pages/JoinFamilyPage',
    'pages/JoinTripPage',
  ],
  /**
   * 隐私接口声明（微信强制）。
   * ==========================================================================
   * 行程安排的「地图选点」走 Taro.chooseLocation（见 TripDetailPage 的
   * ItineraryForm），属于微信隐私接口：未在 app.json 声明 requiredPrivateInfos
   * 时，真机调用直接 fail，选点弹窗根本不出现 —— 表现为「地图插件没了」。
   *
   * 🔴 除了这里，还必须在「微信公众平台 → 设置 → 服务内容声明 → 用户隐私保护
   *    指引」里勾选「收集你选择的位置信息」并填写用途，否则仍会报
   *    api scope is not declared in the privacy agreement。
   */
  requiredPrivateInfos: ['chooseLocation'],
  /**
   * 定位授权弹窗里的用途说明（微信限制 30 个字符）。
   * 与后台「用户隐私保护指引」的用途保持一致：只用于行程地点选择与地图展示，
   * 不读取手机当前位置，也不做导航、推荐或广告。
   */
  permission: {
    'scope.userLocation': {
      desc: '用于选择行程地点并在地图展示路线',
    },
  },
  window: {
    backgroundTextStyle: 'light',
    navigationBarBackgroundColor: '#f5f0e4',
    // 2026-10-16 需求：小程序顶部标题统一为「旅行管家AllInOne」（原「家庭出行计划」）
    navigationBarTitleText: '旅行管家AllInOne',
    navigationBarTextStyle: 'black',
    backgroundColor: '#f5f0e4',
  },
  tabBar: {
    color: '#a89e88',
    selectedColor: '#1e5b45',
    backgroundColor: '#fbf7ec',
    borderStyle: 'black',
    list: [
      { pagePath: 'pages/HomePage', text: '总览' },
      { pagePath: 'pages/PlanPage', text: '规划' },
      { pagePath: 'pages/TripsPage', text: '行程' },
      { pagePath: 'pages/ItemsPage', text: '物品' },
      { pagePath: 'pages/ProfilePage', text: '我的' },
    ],
  },
};
