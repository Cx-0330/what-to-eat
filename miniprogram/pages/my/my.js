/**
 * 我的投稿 —— 看审核进度 / 驳回原因
 *
 * 为什么要单独一页：
 *   提交完只说一句「已提交」是不够的。用户第二天回来看，必须能回答
 *   「我那条到底通过没、为什么被驳回、我该改哪里」。
 *   这页也顺便承载「管理员入口」（仅管理员可见），
 *   让审核权限不靠藏 URL，而靠云函数鉴权。
 *
 * 数据全部走云函数 mySubmissions：云函数里按 owner_openid 过滤，
 * 客户端拿不到别人的投稿，即使集合权限配错也不会越权。
 */

const api = require('../../utils/ugc-api');
const ugc = require('../../utils/ugc');

function formatTime(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

function shapeDish(d) {
  const images = Array.isArray(d.image_urls) ? d.image_urls : [];
  return {
    id: d.id,
    dish_name: d.dish_name,
    shop_name: d.shop_name || '',
    price: d.price,
    meta: [d.is_spicy, d.is_meat === '不限' ? '荤素不限' : d.is_meat,
      d.main_food && d.main_food !== '不限' ? `主食${d.main_food}` : '']
      .filter(Boolean).join(' · '),
    cover: images[0] || '',
    images,
    status: d.status || ugc.STATUS.PENDING,
    statusText: ugc.statusText(d.status),
    reject_reason: d.reject_reason || '',
    timeText: formatTime(d.created_at),
  };
}

function shapeShop(s) {
  return {
    id: s.id,
    shop_name: s.shop_name,
    address: s.address || '',
    area: s.area || '',
    status: s.status || ugc.STATUS.PENDING,
    statusText: ugc.statusText(s.status),
    reject_reason: s.reject_reason || '',
    timeText: formatTime(s.created_at),
  };
}

Page({
  data: {
    loading: true,
    ready: false,
    error: '',
    isAdmin: false,
    tab: 'dishes',
    dishes: [],
    shops: [],
    counts: { pending: 0, approved: 0, rejected: 0 },
  },

  onShow() {
    this.load();
  },

  async load() {
    const ready = api.isCloudReady();
    if (!ready) {
      this.setData({
        loading: false,
        ready: false,
        error: '云开发还没配置好，投稿记录存在云端，配好 envId 后才能看。',
      });
      return;
    }

    this.setData({ loading: true, error: '', ready: true });
    const r = await api.mySubmissions();
    if (!r.ok) {
      this.setData({ loading: false, error: r.message });
      return;
    }

    const dishes = (r.dishes || []).map(shapeDish);
    const shops = (r.shops || []).map(shapeShop);
    const counts = { pending: 0, approved: 0, rejected: 0 };
    dishes.concat(shops).forEach((x) => {
      if (counts[x.status] != null) counts[x.status] += 1;
    });

    this.setData({
      loading: false,
      isAdmin: Boolean(r.isAdmin),
      dishes,
      shops,
      counts,
    });
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab !== 'dishes' && tab !== 'shops') return;
    this.setData({ tab });
  },

  onGoPublish() {
    wx.navigateTo({ url: '/pages/publish/publish' });
  },

  onGoReview() {
    wx.navigateTo({ url: '/pages/review/review' });
  },

  onGoHome() {
    wx.reLaunch({ url: '/pages/index/index' });
  },

  onPreview(e) {
    const index = Number(e.currentTarget.dataset.index);
    const kind = e.currentTarget.dataset.kind;
    const list = kind === 'shop' ? this.data.shops : this.data.dishes;
    const item = list[index];
    if (!item || !item.images || !item.images.length) return;
    wx.previewImage({ urls: item.images, current: item.images[0] });
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },
});
