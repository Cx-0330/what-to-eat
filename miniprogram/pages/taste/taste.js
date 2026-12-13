/**
 * 口味设置页 —— 5 题冷启动
 *
 * 设计原则（重要）：
 *   1. 一次只问一题，不做成一整页 20 个复选框。整页表单的完成率极低。
 *   2. 每题都有「跳过」—— 冷启动阶段逼用户填全 5 题会直接流失。
 *   3. 最后一题之前的选择已在累积，用户能感到"快结束了"。
 *   4. 只问决定推荐结果的东西，不问昵称、性别、年龄这类无用于推荐的问题。
 *
 * 实现细节：WXML 里不能调用 includes，所以选项会展开成
 *   [{ value, label, picked }] 的视图数组，模板只读 item.picked。
 */

const store = require('../../utils/store');

const STEPS = [
  {
    key: 'likeTags',
    title: '你平时爱吃什么口味？',
    desc: '可多选，也可以先跳过——用几次之后系统会自己学',
    type: 'multi',
    options: [
      '下饭', '家常', '重口', '清淡', '汤面', '热乎',
      '酸甜', '快餐', '出餐快', '解馋', '饱腹', '便宜',
    ],
    optional: true,
  },
  {
    key: 'avoidStaples',
    title: '有没有不想吃的主食？',
    desc: '比如「今天不想吃面」——这类排除往往比正向选择更管用',
    type: 'multi',
    options: ['饭', '面', '粉', '粥'],
    labels: { 饭: '米饭', 面: '面食', 粉: '粉类', 粥: '粥' },
    optional: true,
  },
  {
    key: 'allergens',
    title: '有过敏或忌口的东西吗？',
    desc: '选中后这类菜永远不会出现在推荐里（硬排除，不做权重补偿）',
    type: 'multi',
    options: ['花生', '鸡蛋', '奶', '麸质', '大豆', '鱼', '虾', '坚果'],
    optional: true,
  },
  {
    key: 'maxSpicy',
    title: '辣度能接受多少？',
    desc: '超过这个辣度的菜会被直接过滤掉',
    type: 'single',
    options: [
      { value: 0, label: '完全不辣' },
      { value: 1, label: '微辣可以' },
      { value: 2, label: '中辣没问题' },
      { value: 3, label: '多辣都行' },
    ],
    optional: false,
  },
  {
    key: 'budget',
    title: '每顿大概愿意花多少？',
    desc: '超出预算的菜会被过滤。选「不限」就不按价格筛选',
    type: 'single',
    options: [
      { value: 10, label: '10 元以内' },
      { value: 15, label: '15 元以内' },
      { value: 20, label: '20 元以内' },
      { value: 0, label: '不限' },
    ],
    optional: false,
  },
];

Page({
  data: {
    step: 0,
    total: STEPS.length,
    current: null,       // 当前题的展示配置（含展开后的 options）
    answers: {
      likeTags: [],
      avoidTags: [],
      avoidStaples: [],
      allergens: [],
      maxSpicy: 3,
      budget: 0,
    },
    saving: false,
    canNext: true,
    swapClass: 'swap-a',   // 切题动画：在 swap-a / swap-b 间交替，强制重播
  },

  onLoad() {
    this.restoreDraft();
    this.renderStep(0);
  },

  /** 之前填过就回填，避免重进小程序要重填 */
  async restoreDraft() {
    try {
      const { profile } = await store.loadProfile();
      if (profile && store.isComplete(profile)) {
        this.setData({
          answers: {
            likeTags: profile.likeTags || [],
            avoidTags: profile.avoidTags || [],
            avoidStaples: profile.avoidStaples || [],
            allergens: profile.allergens || [],
            maxSpicy: profile.maxSpicy,
            budget: profile.budget,
          },
        });
        this.renderStep(this.data.step);
      }
    } catch (e) {
      console.warn('[taste] 回填失败', e);
    }
  },

  /** 按当前答案把选项展开成视图数组 */
  buildViewOptions(step) {
    const answers = this.data.answers;
    if (step.type === 'multi') {
      const chosen = answers[step.key] || [];
      return step.options.map((v) => ({
        value: v,
        label: (step.labels && step.labels[v]) || v,
        picked: chosen.includes(v),
      }));
    }
    // single
    const cur = answers[step.key];
    return step.options.map((o) => ({
      value: o.value,
      label: o.label,
      picked: cur === o.value,
    }));
  },

  renderStep(i) {
    const step = STEPS[i];
    if (!step) return;
    // 只有「换了一题」才切动画名。点选项也会走 renderStep，若不区分，
    // 每点一下整张卡就重播一次入场动画，看着很晕。
    const isStepChange = this._lastStep !== i;
    const nextSwap = isStepChange
      ? (this.data.swapClass === 'swap-a' ? 'swap-b' : 'swap-a')
      : this.data.swapClass;
    this._lastStep = i;
    this.setData({
      step: i,
      swapClass: nextSwap,
      current: Object.assign({}, step, { options: this.buildViewOptions(step) }),
    });
  },

  /** 统一的选项点击入口，按当前题型分派（避免在 WXML 里动态绑定 handler 名） */
  onPick(e) {
    const step = this.data.current;
    if (!step) return;
    if (step.type === 'multi') this.onToggleOption(e);
    else this.onPickSingle(e);
  },

  /** 多选：切换某一项 */
  onToggleOption(e) {
    const step = this.data.current;
    if (!step || step.type !== 'multi') return;

    const val = e.currentTarget.dataset.value;
    const key = step.key;
    const list = (this.data.answers[key] || []).slice();
    const idx = list.indexOf(val);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(val);

    const answers = Object.assign({}, this.data.answers);
    answers[key] = list;
    this.setData({ answers });
    this.renderStep(this.data.step);
  },

  /** 单选 */
  onPickSingle(e) {
    const step = this.data.current;
    if (!step || step.type !== 'single') return;

    // 单选值可能是 0（「完全不辣」「不限」），Number(0) 合法，
    // 但不能用 truthy 判断，否则 0 会被当成没选
    const val = Number(e.currentTarget.dataset.value);
    if (Number.isNaN(val)) return;

    const answers = Object.assign({}, this.data.answers);
    answers[step.key] = val;
    this.setData({ answers });
    this.renderStep(this.data.step);
  },

  onNext() {
    if (this.data.step >= STEPS.length - 1) {
      this.onFinish();
      return;
    }
    this.renderStep(this.data.step + 1);
  },

  onPrev() {
    if (this.data.step <= 0) return;
    this.renderStep(this.data.step - 1);
  },

  onSkip() {
    this.onNext();
  },

  async onFinish() {
    if (this.data.saving) return;
    this.setData({ saving: true });

    const payload = {
      likeTags: this.data.answers.likeTags,
      avoidTags: this.data.answers.avoidTags,
      avoidStaples: this.data.answers.avoidStaples,
      allergens: this.data.answers.allergens,
      maxSpicy: this.data.answers.maxSpicy,
      budget: this.data.answers.budget,
    };

    try {
      const res = await store.saveProfile(payload);

      if (res.source === 'cloud') {
        wx.showToast({ title: '已保存', icon: 'success', duration: 1200 });
        setTimeout(() => wx.navigateBack(), 900);
      } else {
        // 明确告知降级，而不是假装成功
        wx.showModal({
          title: '已保存到本机',
          content: res.message,
          showCancel: false,
          confirmText: '知道了',
          success: () => wx.navigateBack(),
        });
      }
    } catch (err) {
      console.error('[taste] 保存失败', err);
      wx.showToast({ title: '保存失败，请重试', icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },
});
