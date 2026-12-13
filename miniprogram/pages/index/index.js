/**
 * 首页 —— 给用户看的入口页
 *
 * 设计原则（第 6 / 7 模块改造 + 2026-12 UGC 改造）：
 *   1. 首屏只有一个主 CTA「今天吃森么」，其余全部收起来。
 *   2. 环境自检等前后端地基信息在 pages/admin/admin，首页不碰。
 *   3. 第 7 模块起取消「前置口味设置问卷」：用户点主 CTA 后先进
 *      pages/pick/pick 选几个当次筛选标签，再跳推荐页出结果。
 *   4. 餐段问候用推荐引擎同一个 mealOfHour()，避免两处口径分叉。
 *   5. UGC：右下角悬浮「＋」进投稿页（店铺 → 菜品 → 确认），
 *      底下「我的投稿」看审核进度。两个入口都只做跳转，不在这里查数据。
 *
 * 动效：见 app.wxss 动效层（一次性横向轻滑、进场即静止）。
 */

const engine = require('../../utils/recommend');

const GREETINGS = {
  早: { title: '早上好', sub: '今天的第一顿，交给它决定' },
  中: { title: '中午好', sub: '别纠结了，点一下就有答案' },
  晚: { title: '晚上好', sub: '辛苦一天，吃点想吃的' },
};

Page({
  data: {
    greeting: '你好',
    greetingSub: '今天吃森么？',
  },

  onLoad() {
    this.refreshGreeting();
  },

  onShow() {
    this.refreshGreeting();
  },

  /** 餐段决定问候语，和推荐引擎用同一个小时口径 */
  refreshGreeting() {
    const g = GREETINGS[engine.mealOfHour()] || GREETINGS.中;
    this.setData({ greeting: g.title, greetingSub: g.sub });
  },

  /** 主 CTA：先进筛选标签页，选完由 pick 页跳推荐页 */
  onGoPick() {
    wx.navigateTo({ url: '/pages/pick/pick' });
  },

  /** 管理员入口：地基自检 / 环境 / 数据量 / 审核台都在这里 */
  onGoAdmin() {
    wx.navigateTo({ url: '/pages/admin/admin' });
  },

  /** UGC 发布入口：添加店铺 + 菜品 */
  onGoPublish() {
    wx.navigateTo({ url: '/pages/publish/publish' });
  },

  /** 我的投稿：审核进度与驳回原因 */
  onGoMine() {
    wx.navigateTo({ url: '/pages/my/my' });
  },
});
