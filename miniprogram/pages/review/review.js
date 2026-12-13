/**
 * 内容审核台 —— 管理员专用（UGC 的第二道闸，也是最后一道）
 *
 * 为什么必须有：
 *   机审（msgSecCheck / imgSecCheck）只能拦「明显违规」。谐音店名、擦边图、
 *   广告二维码、把联系方式写在图里 —— 这些都要人看。平台合规的责任在人审，
 *   不在接口。
 *
 * 权限怎么判：
 *   页面本身不做任何「隐藏入口 = 安全」的假设。每次操作都调云函数，
 *   云函数用 OPENID 查 users.role，或比对环境变量 ADMIN_OPENIDS。
 *   非管理员即使手输 URL 进来，也只会看到「需要管理员权限」。
 *
 * 审核动作：
 *   通过 → status = approved（菜品立刻可被推荐）
 *   驳回 → status = rejected + reject_reason（展示在「我的投稿」）
 *   店铺被驳回时，云函数会把它名下已通过的菜品一起下架（避免「无主菜」）。
 */

const api = require('../../utils/ugc-api');
const ugc = require('../../utils/ugc');
const dishRepo = require('../../utils/dishes');

function formatTime(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function shapeDish(d) {
  const images = Array.isArray(d.image_urls) ? d.image_urls : [];
  return {
    id: d.id,
    dish_name: d.dish_name,
    shop_id: d.shop_id || '',
    shop_name: d.shop_name || '',
    shop_status: d.shop_status || '',
    shop_approved: d.shop_status === 'approved',
    price: d.price,
    meta: [d.is_spicy, d.is_meat === '不限' ? '荤素不限' : d.is_meat,
      d.main_food && d.main_food !== '不限' ? `主食${d.main_food}` : '',
      Array.isArray(d.meal) && d.meal.length && d.meal.length < 3
        ? d.meal.map((m) => ({ 早: '早餐', 中: '午餐', 晚: '晚餐' }[m] || m)).join('/')
        : '']
      .filter(Boolean).join(' · '),
    tags: (d.flavor_tags || []).concat(d.eat_tags || []),
    allergens: d.allergens || [],
    allergenText: (d.allergens || []).join(' · '),
    note: d.note || '',
    cover: images[0] || '',
    images,
    // 第 2/3 张单独列出来；封面已经大图展示，不重复
    restImages: images.slice(1),
    owner: d.owner_openid || '',
    timeText: formatTime(d.created_at),
  };
}

function shapeShop(s) {
  return {
    id: s.id,
    shop_name: s.shop_name,
    address: s.address || '',
    area: s.area || '',
    location_name: s.location_name || '',
    lat: s.latitude,
    lng: s.longitude,
    owner: s.owner_openid || '',
    timeText: formatTime(s.created_at),
  };
}

Page({
  data: {
    loading: true,
    ready: false,
    isAdmin: false,
    error: '',
    openid: '',
    tab: 'dishes',
    dishes: [],
    shops: [],
    actingId: '',
  },

  onLoad() {
    this.load();
  },

  async load() {
    if (!api.isCloudReady()) {
      this.setData({
        loading: false,
        ready: false,
        error: '云开发还没配置好，审核台读不到待审内容。',
      });
      return;
    }
    this.setData({ loading: true, ready: true, error: '' });
    const r = await api.pendingList();
    if (!r.ok) {
      let openid = '';
      if (r.code === 'NOT_ADMIN') {
        const me = await api.whoami();
        if (me.ok) openid = me.openid || '';
      }
      this.setData({
        loading: false,
        isAdmin: false,
        error: r.message,
        openid,
      });
      return;
    }
    this.setData({
      loading: false,
      isAdmin: true,
      dishes: (r.dishes || []).map(shapeDish),
      shops: (r.shops || []).map(shapeShop),
      openid: r.openid || '',
    });
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab !== 'dishes' && tab !== 'shops') return;
    this.setData({ tab });
  },

  onPreview(e) {
    const index = Number(e.currentTarget.dataset.index);
    const kind = e.currentTarget.dataset.kind;
    const list = kind === 'shop' ? this.data.shops : this.data.dishes;
    const item = list[index];
    if (!item || !item.images || !item.images.length) return;
    wx.previewImage({ urls: item.images, current: item.images[0] });
  },

  /** 点第 2/3 张缩略图：从这张开始预览 */
  onPreviewImg(e) {
    const { kind, index, img } = e.currentTarget.dataset;
    const list = kind === 'shop' ? this.data.shops : this.data.dishes;
    const item = list[Number(index)];
    if (!item || !item.images || !item.images.length) return;
    const pos = Number(img) + 1;   // restImages 从第二张开始
    const current = item.images[pos] || item.images[0];
    wx.previewImage({ urls: item.images, current });
  },

  /** 通过：二次确认，避免误点把没看过的内容放上线 */
  onApprove(e) {
    const { kind, id } = e.currentTarget.dataset;
    const isDish = kind === 'dishes';
    wx.showModal({
      title: isDish ? '通过这道菜？' : '通过这家店？',
      content: isDish
        ? '通过后它马上会出现在推荐结果里。确认已经看过图片和文字？'
        : '通过后用户就能往这家店加菜。确认店名和地址没问题？',
      confirmText: '通过',
      success: (res) => {
        if (res.confirm) this.review(kind, id, 'approved', '');
      },
    });
  },

  /** 驳回：必须写原因，展示给投稿人 */
  onReject(e) {
    const { kind, id } = e.currentTarget.dataset;
    wx.showModal({
      title: '驳回并说明原因',
      editable: true,
      placeholderText: '例如：图片看不清 / 店名含广告 / 地址与地图不符',
      success: (res) => {
        if (!res.confirm) return;
        const reason = String(res.content || '').trim();
        if (!reason) {
          wx.showToast({ title: '要写驳回原因', icon: 'none' });
          return;
        }
        this.review(kind, id, 'rejected', reason.slice(0, 100));
      },
    });
  },

  async review(kind, id, decision, reason) {
    if (this.data.actingId) return;
    this.setData({ actingId: id });
    const r = await api.review({
      collection: kind,
      id,
      decision,
      reason,
    });
    this.setData({ actingId: '' });

    if (!r.ok) {
      wx.showModal({ title: '操作失败', content: r.message, showCancel: false });
      return;
    }

    // 本地移除，不用整页重拉
    const key = kind === 'dishes' ? 'dishes' : 'shops';
    const list = this.data[key].filter((x) => x.id !== id);

    // 通过店铺后，待审菜品卡片上的「店铺待审核」标记要同步（否则审核员会以为要先重启）
    const dishes = this.data.dishes.map((d) => (
      kind === 'shops' && decision === 'approved' && d.shop_id === id
        ? Object.assign({}, d, { shop_approved: true, shop_status: 'approved' })
        : d
    ));

    this.setData({ [key]: list, dishes });

    if (decision === 'approved' && kind === 'dishes') {
      // 审核通过后让推荐页立刻能读到：清掉 30 分钟本地缓存
      dishRepo.clearCache();
    }
    wx.showToast({
      title: decision === 'approved' ? '已通过' : '已驳回',
      icon: 'success',
      duration: 1200,
    });
  },

  onGoAdmin() {
    wx.navigateTo({ url: '/pages/admin/admin' });
  },

  onRetry() {
    this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },
});
