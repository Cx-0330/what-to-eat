/**
 * 筛选标签页（第 7 模块新增）—— 点「今天吃森么」后的第二页
 *
 * 交互形态（2026-11-14 本人要求改版）：**逐步推进** ——
 *   一屏只出一种 tag，点完（多选需按「下一题」确认，单选点了即过）自动进下一组，
 *   最后一步是「看结果」。取代旧版 8 张组卡一屏全铺的形态。
 *
 * 关键设计：
 *   1. 8 组选项全部来自 utils/filter-options.js（单一真源），与推荐页的
 *      「本次筛选」面板共用同一份词表 —— 改一处两边同步，不会口径分叉。
 *      组的顺序 = fo.GROUPS 的顺序（哪一餐 → 预算 → 辣度 → 荤素 → 主食 → 风味 → 吃法 → 距离）。
 *   2. 本页只负责收集条件 + 动画，不碰推荐算法。选完把 narrow 序列化进
 *      URL 交给推荐页，推荐页 onLoad 反序列化后喂给引擎。
 *   3. 「跳过也行」：每组都可以不选直接下一步；主按钮在最后一步永远可点。
 *   4. 动效延续全局「一次性横向轻滑、进场即静止」：切题交替 swapClass 强制重播，
 *      选中标签一次弹入，顶部进度条平滑推进。全站没有 infinite 循环动画。
 *
 * ─── 「不限也是选了」的真 bug（2026-11-13 用户报障）─────────────────
 *   单选三组（预算/辣度/荤素）默认就落在「不限」上。用户明确点一下「不限」，
 *   narrow 里的值和「没碰过」一模一样（budget=0 / maxSpicy=null / meat=''），
 *   于是：顶部计数显示「0 项已选」，推荐页也把这次当成"未筛选"。
 *   修法：显式点过任何一个单选项（含「不限」）就记 explicit 单选集合，
 *   计数与摘要按「点过的组」算，序列化时以 ?all=1 告诉推荐页"这是明确选出来的"。
 *   这样「我就想选不限」≠「我什么都没选」。
 *
 * ─── 餐段计数口径（2026-11-14 用户报障「选了数量不变」）──────────────
 *   多选组按「勾几个算几项」计（默认勾「午餐+晚餐」= 初始 2 项），所见即所选。
 */

const fo = require('../../utils/filter-options');

Page({
  data: {
    groups: [],          // 8 组视图（沿用单一真源的结构，逐组取用）
    totalGroups: fo.GROUPS.length,
    step: 0,             // 当前组下标：0..totalGroups-1；totalGroups = 完成页
    current: null,       // 当前组的视图 {key,title,type,opts}
    pickedCount: 0,      // 已选了几项（顶部数字 + 进度条）
    meterPct: 6,         // 进度条宽度：按组数推进（切到第 n 组 = n/totalGroups）
    summary: '',         // 已选条件的人话摘要
    hasAny: false,       // 是否有任意生效条件（含明确点过的「不限」）
    swapClass: 'swap-a', // 切题时交替，强制重播整卡动画
    done: false,         // 是否已走完全部组（完成页）
  },

  onLoad(options) {
    // 既可能是首页首次进入（无参数），也可能是推荐页底部「重选条件」
    // 带着已有条件回来。后者要把上次的勾选回填，不能让用户从头再选。
    this.narrow = fo.deserialize(options && options.narrow);
    // 明确点过的单选组（field 名集合）。来源：
    //   a) narrow 本身有生效条件（具体值）→ 那些组显然是用户点过的
    //   b) URL 带 all=1（推荐页「重选条件」回跳，且之前明确点过「不限」）
    //      → 三个单选组都按"点过"还原，用户看到的是他上次留下的状态
    this.explicitSingles = [];
    ['budget', 'maxSpicy', 'meat'].forEach((f) => {
      if (fo.singleFieldSet(this.narrow, f)) this.explicitSingles.push(f);
    });
    if (fo.hasExplicitMark(options && options.all) && this.explicitSingles.length === 0) {
      this.explicitSingles = ['budget', 'maxSpicy', 'meat'];
    }
    // 回跳时若上次已经走到完成页，同样从第 1 组开始改 —— 修改勾选要看得见全貌
    this.allGroups = null;   // 惰性构建：render 时按 narrow 重建
    this.setData({ step: 0, done: false });
    this.render();
  },

  /** 用单一真源重建视图：只渲染当前组的卡片。每次选择/切题后都调用。
   * animate：是否重播整卡滑入动画。只有【切题】（下一步/上一题/跳组）才给 true ——
   * 多选勾选时若也重播，0.4s 的 popIn 动画会不停打断自己（app.wxss 的硬约束：
   * 动画期间 animation 的 transform 覆盖 hover 的 transform），表现为
   * 「连点 tag 卡片一直闪、点了像没反应、卡在同一题」。 */
  render(animate) {
    const n = fo.normalizeNarrow(this.narrow);
    this.narrow = n;
    const groups = fo.buildAllGroups(n);
    const step = this.data.step;
    const cnt = fo.countPicked(n, this.explicitSingles);
    // 进度按「走到第几组」推进，而不是按勾了几项 —— 逐步形态下组数才是进度
    const pct = Math.max(6, Math.min(100, Math.round(((step + 1) / groups.length) * 100)));
    this.setData({
      groups,
      current: step < groups.length ? groups[step] : null,
      pickedCount: cnt,
      meterPct: pct,
      summary: fo.buildSummary(n, this.explicitSingles),
      hasAny: fo.isNarrowed(n) || this.explicitSingles.length > 0,
      done: step >= groups.length,
      // 仅切题时交替 swap（animation-name 变化即重播）；纯勾选保持不变
      swapClass: animate
        ? (this.data.swapClass === 'swap-a' ? 'swap-b' : 'swap-a')
        : this.data.swapClass,
    });
  },

  /** 统一的标签点击入口：按 data-type 分派单选 / 多选 */
  onPick(e) {
    const { field, value, type } = e.currentTarget.dataset;
    if (type === 'single') {
      // 单选：点了（哪怕点的是「不限」）就记显式选择，然后自动进下一组 ——
      // 单选语义下"选了哪个"已经明确，再点一次「下一题」是多余动作。
      // 先切题（重播动画）再落勾选态，一次 setData 完成，避免两段动画打架。
      this.narrow = fo.applySingle(this.narrow, field, value);
      if (!this.explicitSingles.includes(field)) {
        this.explicitSingles = this.explicitSingles.concat(field);
      }
      const next = Math.min(this.data.step + 1, this.data.totalGroups);
      this.setData({ step: next });
      this.render(true);
      return;
    }

    this.narrow = fo.applyMulti(this.narrow, field, value);
    const n = fo.normalizeNarrow(this.narrow);

    // 排他万能牌（「都可以吃」）：勾它的意图就是"这组我没意见"，
    // 与单选同权 —— 勾完自动进下一题（2026-11-14 用户反馈：点了不跳）。
    // 反向切换（勾了「不吃 xx」把万能牌顶掉）不算明确表态，仍留在原地。
    const isWildcardOn = n.avoidStaples && n.avoidStaples.includes(fo.STAPLE_ALL);
    const wasWildcardOn = (this._prevStaples || []).includes(fo.STAPLE_ALL);
    this._prevStaples = (n.avoidStaples || []).slice();
    if (field === 'avoidStaples' && isWildcardOn && !wasWildcardOn) {
      const next = Math.min(this.data.step + 1, this.data.totalGroups);
      this.setData({ step: next });
      this.render(true);
      return;
    }

    // 普通多选：只更新勾选态，停在原地让用户继续勾，由「下一题」确认推进。
    // 不重播整卡动画（animate 不传）—— 这是「卡在同一题」抖动的根因修复。
    this.render();
  },

  /** 下一题 / 看结果：推进一组；最后一组按下去就是完成页（主按钮出结果） */
  onNext() {
    const next = this.data.step + 1;
    this.setData({ step: next });
    this.render(true);
  },

  /** 上一题：改前面组的勾选用 */
  onPrev() {
    if (this.data.step === 0) return;
    this.setData({ step: this.data.step - 1 });
    this.render(true);
  },

  /** 直接点进度指示器跳组（完成页也能回任意组） */
  onJump(e) {
    const idx = Number(e.currentTarget.dataset.index);
    if (!Number.isFinite(idx) || idx < 0 || idx >= this.data.totalGroups) return;
    this.setData({ step: idx, done: false });
    this.render(true);
  },

  /** 清除所有选择，回到默认（显式记录一并清掉；停在当前组方便重选） */
  onClear() {
    this.narrow = fo.defaultNarrow();
    this.explicitSingles = [];
    this.render();
    wx.showToast({ title: '已清除', icon: 'none', duration: 1000 });
  },

  /** 主按钮：带上条件跳推荐页。没选也能点（narrow 全默认）。
   * 明确点过单选组（含「不限」）时附 all=1：narrow 本身区分不了
   * 「点过不限」和「没点」，这个标记就是两者唯一的区别。 */
  onGoRecommend() {
    const q = fo.serialize(this.narrow, this.explicitSingles);
    const allMark = this.explicitSingles.length > 0 ? '&all=1' : '';
    wx.navigateTo({ url: `/pages/recommend/recommend?narrow=${q}${allMark}` });
  },
});