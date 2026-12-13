/**
 * 发布页 —— UGC 三步表单（店铺 → 菜品 → 确认）
 *
 * 产品要求（docs/13）：
 *   1. 店铺和菜品分两步：先拿到 shop_id，菜品才能挂到店上。
 *   2. 位置必须走 wx.chooseLocation（腾讯地图点选），
 *      同时存「文字地址 + 经纬度」——只存文字地址后续做不了按距离推荐。
 *   3. 图片走 chooseMedia → compressImage → 云存储，提交时统一上传，
 *      避免用户中途放弃后在云存储里留一堆孤儿文件。
 *   4. 提交后状态是 pending：机审只拦明显违规，**上线必须人工审核**。
 *
 * 失败处理的原则：所有失败都在页面上说清「哪一步、为什么、怎么改」，
 * 不把云函数的 code 直接甩给用户，也不在失败后丢掉已填内容。
 */

const ugc = require('../../utils/ugc');
const api = require('../../utils/ugc-api');
const upload = require('../../utils/upload');

const EMPTY_SHOP = {
  shop_name: '',
  address: '',
  area: '食堂',
  latitude: null,
  longitude: null,
  location_name: '',
};

function emptyDish() {
  return {
    dish_name: '',
    price: '',
    is_spicy: '不辣',
    is_meat: '不限',
    main_food: '不限',
    flavor_tags: [],
    eat_tags: [],
    meal: ['早', '中', '晚'],
    allergens: [],
    note: '',
  };
}

const STEP_TITLES = ['添加店铺', '添加菜品', '确认提交'];

Page({
  data: {
    step: 0,
    totalSteps: 3,
    stepTitle: STEP_TITLES[0],
    meterPct: 33,

    cloudReady: false,
    cloudError: '',

    shopMode: 'new',          // 'new' | 'existing'
    shops: [],
    shopsLoading: false,
    shopsError: '',
    shopPickedId: '',

    newShop: Object.assign({}, EMPTY_SHOP),
    form: emptyDish(),
    images: [],               // [{ tempFilePath, size }]
    errors: {},
    agreement: false,
    steps: [1, 2, 3],

    // 多选勾选态：WXML 里不能调 indexOf()，视图态必须在 JS 里预计算
    flavorPicked: {},
    eatPicked: {},
    mealPicked: { 早: true, 中: true, 晚: true },
    allergenPicked: {},

    submitted: false,
    result: null,

    // 确认页的派生文案（WXML 不做拼接）
    confirmMeal: '',
    confirmTags: '',
    confirmAllergens: '',

    submitting: false,
    progressText: '',

    createdShop: null,        // 本单实际使用的店铺 { id, shop_name, status }

    // 选项全部来自 utils/ugc.js（= 筛选面板单一真源），页面不做第二套词表
    spicyOpts: ugc.SPICY_OPTS,
    meatOpts: ugc.MEAT_OPTS,
    mainFoodOpts: ugc.MAIN_FOOD_OPTS,
    mealOpts: ugc.MEAL_OPTS,
    flavorOpts: ugc.FLAVOR_OPTS,
    eatOpts: ugc.EAT_OPTS,
    allergenOpts: ugc.ALLERGEN_OPTS,
    areaOpts: ugc.AREA_OPTS,
    maxImages: ugc.LIMITS.maxImages,
    noteMax: ugc.LIMITS.noteMax,
  },

  onLoad() {
    const ready = api.isCloudReady();
    this.setData({
      cloudReady: ready,
      cloudError: ready ? '' : '云开发还没配置好。投稿要存到云端，先按首页底部「管理员 · 环境与自检」把 envId 填上。',
    });
    this.pickedShop = null;
    if (ready) this.loadShops();
  },

  // ─────────────────────────────── 数据加载

  async loadShops() {
    this.setData({ shopsLoading: true, shopsError: '' });
    const r = await api.shops();
    if (!r.ok) {
      this.setData({ shopsLoading: false, shopsError: r.message });
      // 读不到店铺列表不影响「新建店铺」，只影响「挂到已有店铺」
      console.warn('[publish] 读店铺列表失败', r.message);
      return;
    }
    this.setData({ shops: r.shops || [], shopsLoading: false, shopsError: '' });
  },

  // ─────────────────────────────── 通用交互

  setStep(step) {
    const s = Math.max(0, Math.min(this.data.totalSteps - 1, step));
    this.setData({
      step: s,
      stepTitle: STEP_TITLES[s],
      meterPct: Math.round(((s + 1) / this.data.totalSteps) * 100),
    });
  },

  /** 校验失败：把错误挂到字段上（输入框下方显示）+ Toast 第一条 */
  failWith(v) {
    const errors = Object.assign({}, this.data.errors);
    if (v && v.field) errors[v.field] = v.message;
    this.setData({ errors });
    if (v && v.message) {
      wx.showToast({ title: v.message, icon: 'none', duration: 2200 });
    }
    return false;
  },

  clearError(field) {
    if (!field || !this.data.errors[field]) return;
    const errors = Object.assign({}, this.data.errors);
    delete errors[field];
    this.setData({ errors });
  },

  /** 统一的失败弹窗：把云函数的人话 message 展示出来 */
  showFail(message) {
    wx.showModal({ title: '提交失败', content: message, showCancel: false });
  },

  // ─────────────────────────────── 第 1 步：店铺

  onShopMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode !== 'new' && mode !== 'existing') return;
    this.setData({ shopMode: mode, errors: {} });
  },

  onPickShop(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ shopPickedId: id });
  },

  onShopInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    const newShop = Object.assign({}, this.data.newShop);
    newShop[field] = e.detail.value;
    this.setData({ newShop });
    this.clearError(field);
  },

  /** 地图选点：必须同时拿到经纬度与文字地址 */
  onChooseLocation() {
    wx.chooseLocation({
      success: (res) => {
        const newShop = Object.assign({}, this.data.newShop, {
          latitude: res.latitude,
          longitude: res.longitude,
          location_name: res.name || '',
          address: this.data.newShop.address || res.address || '',
        });
        this.setData({ newShop });
        this.clearError('location');
        this.clearError('address');
      },
      fail: (err) => {
        const raw = String((err && err.errMsg) || '');
        if (/cancel/i.test(raw)) return;
        wx.showModal({
          title: '打不开地图选点',
          content: '常见原因：小程序后台没开通「位置信息」接口，或用户拒绝了定位授权。\n'
            + '真机上请允许定位；开发者工具里可在「详情 → 本地设置」勾选不校验合法域名后再试。',
          showCancel: false,
        });
      },
    });
  },

  async nextFromShop() {
    if (this.data.submitting) return;

    // 挂到已有店铺：不需要再建一条 shop 文档，直接把 id 交给下一步
    if (this.data.shopMode === 'existing') {
      const shop = this.data.shops.find((s) => s.id === this.data.shopPickedId);
      if (!shop) {
        wx.showToast({ title: '先选一家店铺', icon: 'none' });
        return;
      }
      this.pickedShop = {
        id: shop.id,
        shop_name: shop.shop_name,
        status: shop.status || 'approved',
      };
      this.setData({ createdShop: this.pickedShop });
      this.setStep(1);
      return;
    }

    const payload = ugc.buildShopPayload(this.data.newShop);
    const v = ugc.validateShop(payload);
    if (!v.ok) { this.failWith(v); return; }

    this.setData({ submitting: true, progressText: '正在提交店铺…' });
    const r = await api.submitShop(payload);
    this.setData({ submitting: false, progressText: '' });
    if (!r.ok) {
      this.showFail(r.message);
      return;
    }

    // 店铺提交成功但还在 pending：菜品可以先提交，审核时会先审店铺
    this.pickedShop = {
      id: r.shop.id,
      shop_name: r.shop.shop_name,
      status: r.shop.status || 'pending',
    };
    this.setData({ createdShop: this.pickedShop });
    this.setStep(1);
    wx.showToast({ title: '店铺已提交，待审核', icon: 'none', duration: 1600 });
  },

  // ─────────────────────────────── 第 2 步：菜品

  onDishInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    const form = Object.assign({}, this.data.form);
    form[field] = e.detail.value;
    this.setData({ form });
    this.clearError(field);
  },

  /** 单选（辣度 / 荤素 / 主食）：值就是数据库枚举字符串 */
  onPickSingle(e) {
    const { field, value } = e.currentTarget.dataset;
    if (!field) return;
    const form = Object.assign({}, this.data.form);
    form[field] = value;
    this.setData({ form });
  },

  /** 多选（口味 / 吃法 / 时段 / 过敏原） */
  onToggleMulti(e) {
    const { field, value } = e.currentTarget.dataset;
    if (!field) return;
    const form = Object.assign({}, this.data.form);
    form[field] = ugc.toggle(form[field], value);
    this.setData({ form });
    this.rebuildPicked(form);
  },

  /** 把四个多选数组转成 WXML 可读的勾选态对象 */
  rebuildPicked(form) {
    const f = form || this.data.form;
    const map = (list) => {
      const p = {};
      (list || []).forEach((v) => { p[v] = true; });
      return p;
    };
    this.setData({
      flavorPicked: map(f.flavor_tags),
      eatPicked: map(f.eat_tags),
      mealPicked: map(f.meal),
      allergenPicked: map(f.allergens),
    });
  },

  onPickArea(e) {
    const value = e.currentTarget.dataset.value;
    if (!ugc.AREAS.includes(value)) return;
    const newShop = Object.assign({}, this.data.newShop, { area: value });
    this.setData({ newShop });
    this.clearError('area');
  },

  async onAddImage() {
    const remain = this.data.maxImages - this.data.images.length;
    if (remain <= 0) {
      wx.showToast({ title: `最多 ${this.data.maxImages} 张`, icon: 'none' });
      return;
    }
    try {
      const picked = await upload.pickImages(remain);
      if (!picked.length) return;
      this.setData({ images: this.data.images.concat(picked) });
      this.clearError('image_urls');
    } catch (err) {
      console.warn('[publish] 选图失败', err);
      wx.showToast({ title: '选图失败，请重试', icon: 'none' });
    }
  },

  onRemoveImage(e) {
    const index = Number(e.currentTarget.dataset.index);
    const images = this.data.images.slice();
    if (!Number.isFinite(index) || index < 0 || index >= images.length) return;
    images.splice(index, 1);
    this.setData({ images });
  },

  onPreviewImage(e) {
    const index = Number(e.currentTarget.dataset.index);
    const urls = this.data.images.map((x) => x.tempFilePath);
    if (!urls.length) return;
    wx.previewImage({ urls, current: urls[index] || urls[0] });
  },

  nextFromDish() {
    const v = ugc.validateDish(this.data.form, { imageCount: this.data.images.length });
    if (!v.ok) { this.failWith(v); return; }

    const form = this.data.form;
    const mealText = !form.meal.length || form.meal.length === 3
      ? '全天'
      : form.meal.map((m) => ({ 早: '早餐', 中: '午餐', 晚: '晚餐' }[m] || m)).join('/');
    this.setData({
      confirmMeal: mealText,
      confirmTags: form.flavor_tags.concat(form.eat_tags).join(' · '),
      confirmAllergens: form.allergens.join(' · '),
    });
    this.setStep(2);
  },

  // ─────────────────────────────── 第 3 步：确认与提交

  onToggleAgree() {
    this.setData({ agreement: !this.data.agreement });
  },

  async onSubmit() {
    if (this.data.submitting) return;

    if (!this.pickedShop) {
      wx.showToast({ title: '先选好店铺', icon: 'none' });
      this.setStep(0);
      return;
    }
    if (!this.data.agreement) {
      wx.showToast({ title: '请先勾选投稿承诺', icon: 'none' });
      return;
    }

    const localCheck = ugc.validateDish(this.data.form, { imageCount: this.data.images.length });
    if (!localCheck.ok) {
      this.failWith(localCheck);
      this.setStep(1);
      return;
    }

    this.setData({ submitting: true, progressText: '上传图片 0/' + this.data.images.length });
    let fileIDs = [];
    try {
      fileIDs = await upload.uploadImages(this.data.images, (done, total) => {
        this.setData({ progressText: `上传图片 ${done}/${total}` });
      });
    } catch (err) {
      console.error('[publish] 图片上传失败', err);
      this.setData({ submitting: false, progressText: '' });
      wx.showModal({
        title: '图片上传失败',
        content: '网络不稳定时会这样，已填内容都还在，再点一次提交即可。',
        showCancel: false,
      });
      return;
    }

    const payload = ugc.buildDishPayload(
      Object.assign({}, this.data.form, { image_urls: fileIDs }),
      { shopId: this.pickedShop.id }
    );
    const v = ugc.validateDish(payload);
    if (!v.ok) {
      this.setData({ submitting: false, progressText: '' });
      this.failWith(v);
      this.setStep(1);
      this.cleanupUploaded(fileIDs);
      return;
    }

    this.setData({ progressText: '正在做内容安全检测…' });
    const r = await api.submitDish(payload);
    this.setData({ submitting: false, progressText: '' });

    if (!r.ok) {
      // 机审拦截时服务端会删掉已上传图片；其它失败（网络/重复）保留图片，
      // 用户点重试就不用重传。这里不主动删，避免「只是网络抖一下」白传一遍。
      this.showFail(r.message);
      return;
    }

    this.setData({
      submitted: true,
      result: {
        dish: r.dish,
        shop: this.pickedShop,
        needManual: Boolean(r.needManual),
      },
    });
    wx.showToast({ title: '已提交，等待审核', icon: 'success', duration: 1600 });
  },

  /** 提交失败时清掉刚上传的孤儿图片（尽力而为，失败不打断主流程） */
  cleanupUploaded(fileIDs) {
    if (!fileIDs.length || !wx.cloud || !wx.cloud.deleteFile) return;
    const task = wx.cloud.deleteFile({ fileList: fileIDs });
    if (task && typeof task.catch === 'function') task.catch(() => {});
  },

  // ─────────────────────────────── 导航与结果页

  onPrev() {
    if (this.data.step === 0) return;
    this.setStep(this.data.step - 1);
  },

  onNext() {
    if (this.data.step === 0) this.nextFromShop();
    else if (this.data.step === 1) this.nextFromDish();
  },

  onAgain() {
    this.pickedShop = null;
    this.setData({
      step: 0,
      stepTitle: STEP_TITLES[0],
      meterPct: 33,
      shopMode: 'new',
      shopPickedId: '',
      newShop: Object.assign({}, EMPTY_SHOP),
      form: emptyDish(),
      images: [],
      errors: {},
      agreement: false,
      steps: [1, 2, 3],
      flavorPicked: {},
      eatPicked: {},
      mealPicked: { 早: true, 中: true, 晚: true },
      allergenPicked: {},
      confirmMeal: '',
      confirmTags: '',
      confirmAllergens: '',
      createdShop: null,
      submitted: false,
      result: null,
    });
    if (this.data.cloudReady) this.loadShops();
  },

  onGoMy() {
    wx.navigateTo({ url: '/pages/my/my' });
  },

  onGoHome() {
    wx.reLaunch({ url: '/pages/index/index' });
  },

  onGoAdmin() {
    wx.navigateTo({ url: '/pages/admin/admin' });
  },
});
