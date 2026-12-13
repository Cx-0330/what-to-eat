/**
 * 一键推荐页 —— 整个产品的价值所在
 *
 * 交互设计（每条都有理由，不要随手改）：
 *   1. 进页面立刻出结果，不需要点按钮。用户是站在食堂门口打开它的，多点一下都是摩擦。
 *   2. 出 1 主推 + 2 备选，其余折叠。给列表 = 没解决问题。
 *   3. 「换一个」把已推荐过的 id 排除掉，保证真的换，不是重排。
 *   4. 吃了 / 不吃 两个按钮：前者写 records（喂给防腻），后者立刻换一个且不写入记录。
 *   5. 菜品来源（云端 / 缓存 / 内置兜底）明示在页面底部，不假装数据是云端来的。
 */

const engine = require('../../utils/recommend');
const store = require('../../utils/store');
const dishRepo = require('../../utils/dishes');
const records = require('../../utils/records');
const fo = require('../../utils/filter-options');   // 筛选选项单一真源（与 pick 页共用）

Page({
  data: {
    loading: true,
    mealText: '',
    sourceText: '',      // 云端 / 缓存 / 兜底
    source: '',
    total: 0,
    kept: 0,
    main: null,
    alts: [],
    others: [],
    showOthers: false,
    relaxedMsg: '',      // 触发放宽时的说明
    emptyMsg: '',        // 候选池全灭时的可执行提示
    whyCounts: null,     // 被过滤掉的数量分布，给人看
    shownIds: [],        // 本次会话已推过的 id，用于「换一个」
    hasProfile: false,
    recording: false,
    eatenFeedback: '',   // 'up' | 'down' | ''
    swapClass: 'swap-a', // 主推卡片切换动画：在 swap-a / swap-b 间交替强制重播

    // ─── 本次筛选（第 5 模块）───
    narrow: {            // 当前生效的临时条件（不写入口味档案）
      budget: 0,         // 0 = 不限
      maxSpicy: null,    // null = 不限
      meat: '',          // '' = 不限
      meals: fo.defaultMeals(), // 餐段多选，默认中|晚；[] = 全时段（不按餐段筛）
      locations: [],     // 距离多选（食堂/堕落街/校外），[] = 不限距离
      avoidStaples: [],
      flavors: [],       // 风味（清淡/重口/酸甜…），多选，命中任一即可
      eats: [],          // 吃法（汤面/凉菜/热乎/饱腹…），多选，命中任一即可
    },
    narrowed: false,     // 是否有生效中的临时条件
    filterOpen: false,   // 筛选面板是否展开
    filterSummary: '',   // 收起时显示的条件摘要，如「¥10 · 不辣」
    mealPicked: {},      // { 中: true, 晚: true } 餐段勾选态，供 WXML 直接读
    locationPicked: {},  // { 食堂: true, ... } 距离勾选态，供 WXML 直接读
    // 面板上的选项：全部来自 utils/filter-options.js 单一真源，与 pick 页共用。
    // 单选三组在 fo 里是 {key,label,raw}，这里映射回旧的 {value,label}
    // 形状，保证 WXML 与既有测试读到的字段不变。
    mealOpts: fo.MEAL_OPTS,
    locationOpts: fo.LOCATION_OPTS.map((o) => ({ value: o.value, label: o.label })),
    budgetOpts: fo.BUDGET_OPTS.map((o) => ({ value: o.raw, label: o.label })),
    spicyOpts: fo.SPICY_OPTS.map((o) => ({ value: o.raw, label: o.label })),
    meatOpts: fo.MEAT_OPTS.map((o) => ({ value: o.raw, label: o.label })),
    stapleOpts: fo.STAPLE_OPTS.map((o) => ({ value: o.value, label: o.label })),
    staplePicked: {},    // { 饭: true, ... } 供 WXML 直接读 picked
    flavorPicked: {},    // 风味标签选中态
    eatPicked: {},       // 吃法标签选中态
    filterGroups: [],    // 单选筛选的视图数组（onLoad 时构建）
    flavorOpts: fo.FLAVOR_OPTS.map((o) => ({ value: o.value, label: o.label })),
    eatOpts: fo.EAT_OPTS.map((o) => ({ value: o.value, label: o.label })),
  },

  onLoad(options) {
    this.dishes = [];
    this.profile = null;
    this.recent = [];
    this.shownIds = [];
    this.busy = false;        // 重入锁用实例变量：data.loading 初始是 true，
                              // 拿它做守卫会把「首次加载」也挡掉，页面永远卡在加载中

    // 第 7 模块：pick 页把选好的条件序列化进 URL 带过来。
    // 没带参数（旧入口 / 测试）就是全默认，行为与改造前一致。
    const narrow = fo.deserialize(options && options.narrow);
    const picked = this.pickedFromNarrow(narrow);

    // 「明确选过不限」的修复（2026-11-13 用户报障）：pick 页用户特意点了
    // 「不限」，URL 带 all=1 标记。此时即使 narrow 全默认，也要把这次当成
    // "有筛选中的条件"——用户会看到「预算不限 · 辣度不限 · 荤素不限」的摘要，
    // 清除按钮也正常出现；而老入口/直接打开（无标记）仍然按未筛选处理。
    // 三个单选都明确点过「不限」才算；只要有一组没点过，就按普通"未选"处理。
    const explicitAll = fo.hasExplicitMark(options && options.all)
      && ['budget', 'maxSpicy', 'meat'].every((f) => !fo.singleFieldSet(narrow, f));
    this.explicitAll = explicitAll;

    // 筛选面板的视图数组必须在首屏就位，否则展开面板是空的
    this.setData(Object.assign({
      narrow,
      filterGroups: this.buildFilterGroups(narrow, explicitAll),
      filterSummary: this.buildSummary(narrow, explicitAll),
      narrowed: fo.isNarrowed(narrow) || explicitAll,
    }, picked));
    this.bootstrap();
  },

  /** 由 narrow 反推出各多选组的 picked 视图态（供 WXML 直接读） */
  pickedFromNarrow(n) {
    const cur = fo.normalizeNarrow(n);
    const map = (list) => {
      const p = {};
      list.forEach((v) => { p[v] = true; });
      return p;
    };
    return {
      mealPicked: map(cur.meals),
      locationPicked: map(cur.locations),
      staplePicked: map(cur.avoidStaples),
      flavorPicked: map(cur.flavors),
      eatPicked: map(cur.eats),
    };
  },

  /** 拉数据 → 出推荐。菜品和记录各自只查一次，口味档案走本地/云端兜底 */
  async bootstrap() {
    if (this.busy) return;
    this.busy = true;
    this.setData({ loading: true, emptyMsg: '', relaxedMsg: '' });

    try {
      // 两件事并行：口味档案 / 菜品库
      const [profileRes, dishRes] = await Promise.all([
        store.loadProfile().catch(() => ({ profile: null })),
        dishRepo.loadDishes().catch(() => ({ dishes: [], source: 'demo', count: 0 })),
      ]);

      this.profile = profileRes.profile || Object.assign({}, store.DEFAULT_PROFILE);
      this.dishes = dishRes.dishes || [];

      const hasProfile = store.isComplete(this.profile);

      // 记录要在拿到菜品之后读（enrichRecords 需要用 dishId 补 stall）
      let recent = [];
      try {
        const r = await records.loadRecentRecords(engine.W.RECENT_DAYS);
        recent = r.records || [];
      } catch (e) {
        console.warn('[recommend] 读记录失败，按无记录处理', e);
      }
      this.recent = recent;

      const sourceText = {
        cloud: '云数据库',
        cache: '本地缓存（上次从云端读到）',
        memory: '会话缓存',
        demo: '内置示例数据（云端还没导入）',
      }[dishRes.source] || dishRes.source;

      this.setData({
        hasProfile,
        source: dishRes.source,
        // 旧菜单还没迁移时如实说明：不是「云端读不到」，而是数据没补 status
        sourceText: dishRes.legacyStatus ? `${sourceText} · 含未迁移旧数据` : sourceText,
        loading: false,
      });

      this.compute([]);
    } catch (err) {
      console.error('[recommend] 初始化失败', err);
      this.setData({ loading: false, emptyMsg: '加载失败：' + ((err && err.message) || err) });
    } finally {
      this.busy = false;
    }
  },

  /** 出结果；excludeIds 用于「换一个」。
   * 餐段（2026-11-13 改）：不再按当前小时推断，直接用 narrow.meals（用户勾的
   * 「哪一餐」多选）。空数组 = 全时段，任何时间都能看到所有在售菜品。 */
  compute(excludeIds) {
    const excl = excludeIds || [];

    // 没填口味也能推 —— 只是不够准。冷启动阶段强制填全会流失。
    const result = engine.recommend(this.dishes, this.profile, this.recent, {
      excludeIds: excl,
      narrow: this.data.narrow,
      meal: fo.normalizeNarrow(this.data.narrow).meals,
    });

    // 把本次推过的 id 累积起来，下次换一个不再重复
    if (result.ok && result.main) {
      const ids = [result.main.id]
        .concat(result.alts.map((a) => a.id))
        .concat(result.others.map((a) => a.id));
      this.shownIds = Array.from(new Set(this.shownIds.concat(ids)));
    }

    // 过滤原因分布，用人话给出来（"20 道没推是因为你在忌口"）
    const counts = result.counts || {};
    const labels = {
      allergen: '含你的忌口',
      spicy: '超过辣度上限',
      budget: '超出预算',
      staple: '你不吃的主食',
      avoidTag: '你不想吃的口味',
      meal: '你勾的餐段不供应',
      soldout: '已停售',
      meat: '荤素不符',
    };
    const whyList = Object.keys(counts)
      .filter((k) => counts[k] > 0)
      .map((k) => ({ key: k, label: labels[k] || k, count: counts[k] }))
      .sort((a, b) => b.count - a.count);

    // tier 0 表示没放宽；放宽时要明确告诉用户，不能偷偷放
    const relaxedMsg = result.tier > 0
      ? `档案里的条件太紧，已放宽「${
        (result.relaxed || []).map((r) => engine.REASON_LABELS[r] || r).join('、')
      }」才凑出结果。`
      : '';

    // 每次出结果都换一个 animation-name，让主推卡片重播入场动画。
    // 「换一个」「改筛选」「清筛选」都走 compute，视觉上就有一次明确的切换。
    const nextSwap = this.data.swapClass === 'swap-a' ? 'swap-b' : 'swap-a';

    this.setData({
      loading: false,
      swapClass: nextSwap,
      mealText: result.mealText || engine.mealLabel(result.meal),
      total: result.total,
      kept: result.kept,
      main: result.main,
      alts: result.alts,
      others: result.others,
      showOthers: this.data.showOthers && result.others.length > 0,
      emptyMsg: result.ok ? '' : (result.message || ''),
      relaxedMsg,
      whyCounts: whyList.length ? whyList : null,
      narrowed: Boolean(result.narrowed) || this.explicitAll === true,
      filterSummary: this.buildSummary(this.data.narrow, this.explicitAll === true),
      filterGroups: this.buildFilterGroups(this.data.narrow, this.explicitAll === true),
    });
  },

  /** 把本次筛选拼成一句人话，收起面板时显示（委托单一真源，与 pick 页一致）。
   * explicitAll：用户在 pick 页明确点过「不限」，摘要要显示「xx不限」而不是空。 */
  buildSummary(n, explicitAll) {
    return fo.buildSummary(n, explicitAll ? ['budget', 'maxSpicy', 'meat'] : []);
  },

  // ─────────────────── 本次筛选交互 ───────────────────

  /** 把单选筛选项展开成视图数组（含 picked 标记），WXML 里不做比较运算 */
  buildFilterGroups(narrow, explicitAll) {
    return fo.buildRadioGroups(narrow);
  },

  onToggleFilter() {
    this.setData({ filterOpen: !this.data.filterOpen });
  },

  /** 单选筛选改条件：一旦用户在面板上动了单选，「明确选过不限」的状态就由
     * 面板自己接管（改了具体值自然不是不限了），显式标记可以清除 */
  onPickFilter(e) {
    const { field, value } = e.currentTarget.dataset;
    // fo.applySingle 内部已处理「不限」空串 → null、budget 数字转换等陷阱
    const narrow = fo.applySingle(this.data.narrow, field, value);
    this.explicitAll = false;

    // 改了条件，之前的已推集合要清空（否则换了条件还带着旧的黑名单，越点越空）
    this.shownIds = [];
    this.setData({ narrow, showOthers: false });
    this.compute([]);
  },

  /** 风味标签多选：命中任一即可。多选生效后「显式不限」就没有意义了，清掉标记 */
  onToggleFlavor(e) {
    const val = e.currentTarget.dataset.value;
    const narrow = fo.applyMulti(this.data.narrow, 'flavors', val);
    const picked = {};
    narrow.flavors.forEach((v) => { picked[v] = true; });

    this.explicitAll = false;
    this.shownIds = [];
    this.setData({ narrow, flavorPicked: picked, showOthers: false });
    this.compute([]);
  },

  /** 吃法标签多选：命中任一即可。多选生效后「显式不限」就没有意义了，清掉标记 */
  onToggleEat(e) {
    const val = e.currentTarget.dataset.value;
    const narrow = fo.applyMulti(this.data.narrow, 'eats', val);
    const picked = {};
    narrow.eats.forEach((v) => { picked[v] = true; });

    this.explicitAll = false;

    this.shownIds = [];
    this.setData({ narrow, eatPicked: picked, showOthers: false });
    this.compute([]);
  },

  /** 主食多选：点了切换。多选生效后「显式不限」就没有意义了，清掉标记 */
  onToggleStaple(e) {
    const val = e.currentTarget.dataset.value;
    const narrow = fo.applyMulti(this.data.narrow, 'avoidStaples', val);
    const picked = {};
    narrow.avoidStaples.forEach((v) => { picked[v] = true; });

    this.explicitAll = false;
    this.shownIds = [];
    this.setData({ narrow, staplePicked: picked, showOthers: false });
    this.compute([]);
  },

  /** 餐段多选（早/中/晚）：点某餐切换勾选。全不勾 = 全时段可选（引擎不过滤餐段） */
  onToggleMeal(e) {
    const val = e.currentTarget.dataset.value;
    const narrow = fo.applyMulti(this.data.narrow, 'meals', val);
    const picked = {};
    narrow.meals.forEach((v) => { picked[v] = true; });

    this.shownIds = [];
    this.setData({ narrow, mealPicked: picked, showOthers: false });
    this.compute([]);
  },

  /** 距离多选（食堂/堕落街/校外）：点某片区切换勾选。全不勾 = 不限距离 */
  onToggleLocation(e) {
    const val = e.currentTarget.dataset.value;
    const narrow = fo.applyMulti(this.data.narrow, 'locations', val);
    const picked = {};
    narrow.locations.forEach((v) => { picked[v] = true; });

    this.shownIds = [];
    this.setData({ narrow, locationPicked: picked, showOthers: false });
    this.compute([]);
  },

  /** 清空本次筛选，回到不限 */
  onClearFilter() {
    const narrow = fo.defaultNarrow();
    this.shownIds = [];
    this.explicitAll = false;   // 清除即回到"真的没筛"，显式不限记录一并清掉
    this.setData({
      narrow,
      mealPicked: {},
      locationPicked: {},
      staplePicked: {},
      flavorPicked: {},
      eatPicked: {},
      showOthers: false,
      filterOpen: false,
    });
    this.compute([]);
    wx.showToast({ title: '已清除筛选', icon: 'none', duration: 1200 });
  },

  /** 换一个：排除本次已推过的，抽新的 */
  onShuffle() {
    if (this.data.loading) return;

    // 重置阈值必须按「当前筛选后还剩多少」来算，不能用 dishes.length。
    // 否则开了「10元以内」只剩 17 道时，按 40 道算出的阈值会让用户白点很多次都换不动。
    // 口径用上一轮的真实候选数 kept（餐段/筛选后的池子），而不是全库 ——
    // 排除集里混着被餐段滤掉的菜，按全库算永远轮不到阈值。
    const poolSize = Math.max(3, this.data.kept || 0);
    const reset = this.shownIds.length >= poolSize;

    if (reset) {
      this.shownIds = [];
      // 只在确实轮完一圈时才提示，避免每点一次都弹
      if (this.data.kept > 0) {
        wx.showToast({ title: '候选池轮一圈了，重新开始', icon: 'none', duration: 1400 });
      }
    }

    const excl = this.shownIds.slice();
    this.setData({ showOthers: false, eatenFeedback: '' });
    this.compute(excl);
  },

  /** 我吃了：写记录喂给防腻，然后自动换一个 */
  async onEat() {
    const main = this.data.main;
    if (!main || this.data.recording) return;

    // 餐段记用户勾的那一档，而不是按当前小时推断（2026-11-19 修）。
    // 餐段语义早在 11-13 就改成「用户勾选、不再按钟点」——晚上勾「早餐」吃米线，
    // 若还按钟点记成「晚」，记录数据就脏了。规则：
    //   勾了餐段 → 取「用户勾选 ∩ 这道菜实际供应」的第一个（如勾早+晚、菜卖早|中|晚，记早）；
    //   全不勾（全时段）→ 回退按钟点（记录需要一档，聊胜于无）。
    const meal = this.pickMealForRecord(main);

    this.setData({ recording: true });
    try {
      const res = await records.addRecord(main, meal, '');
      // 记完立刻更新内存里的 recent，让下一次推荐马上生效，不必重进页面
      this.recent.push({
        dishId: main.id,
        stall: main.stall,
        name: main.name,
        dateKey: records.localDateKey(new Date()),
        meal,
        ts: Date.now(),
      });

      wx.showToast({
        title: res.source === 'cloud' ? '已记录' : '已记在本机',
        icon: 'success',
        duration: 1200,
      });
      this.setData({ recording: false });
      this.onShuffle();
    } catch (e) {
      console.error('[recommend] 记录失败', e);
      wx.showToast({ title: '记录失败', icon: 'none' });
      this.setData({ recording: false });
    }
  },

  /** 这道不想吃：不写记录（避免把"不想吃"污染成"吃过"），直接换 */
  onDislike() {
    this.onShuffle();
  },

  /** 决定「就吃这个」要写进记录的餐段（见 onEat 注释）。
   * 主推的 meal 是 'a|b' 字符串（云导入后），要 parse 成数组再取交集。 */
  pickMealForRecord(main) {
    const meals = Array.isArray(this.data.narrow.meals) ? this.data.narrow.meals : [];
    if (!meals.length) return engine.mealOfHour();
    const served = engine.parseMulti(main.meal);
    const order = ['早', '中', '晚'];
    for (const m of order) {
      if (meals.includes(m) && served.includes(m)) return m;
    }
    return meals[0] || engine.mealOfHour();
  },

  /** 👍/👎 二值反馈。学生不会写点评，冷启动要评分只会拿到空数据 */
  async onFeedback(e) {
    const fb = e.currentTarget.dataset.fb;
    const main = this.data.main;
    if (!main) return;

    this.setData({ eatenFeedback: fb });
    try {
      // 传整道菜：万一用户没点「就吃这个」，setFeedback 会自动补插一条记录，
      // 否则反馈会静默丢失（这正是流程模拟抓到的问题）
      await records.setFeedback(main, records.localDateKey(new Date()), fb);
      wx.showToast({ title: fb === 'up' ? '记住了' : '会少推这类', icon: 'none', duration: 1200 });
    } catch (err) {
      console.warn('[recommend] 反馈保存失败', err);
    }
  },

  onToggleOthers() {
    this.setData({ showOthers: !this.data.showOthers });
  },

  /** 第 7 模块：取消前置口味问卷，底部入口改为「重选条件」回筛选标签页。
   *  带上当前 narrow，让用户在已有条件基础上改，不必从头再选。
   *  「明确选过不限」时附 all=1，pick 页把三个单选组还原成"点过"的状态。 */
  onGoTaste() {
    const q = fo.serialize(this.data.narrow, this.explicitAll === true
      ? ['budget', 'maxSpicy', 'meat'] : []);
    wx.navigateTo({
      url: `/pages/pick/pick?narrow=${q}`
        + (this.explicitAll === true ? '&all=1' : ''),
    });
  },

  /** 从筛选页返回后，档案可能变了，要重算 */
  onShow() {
    if (this.dishes.length && this.data.mealText) {
      this.shownIds = [];
      this.compute([]);
    }
  },

  onPullDownRefresh() {
    dishRepo.clearCache();
    this.dishes = [];
    this.shownIds = [];
    this.bootstrap().then(() => wx.stopPullDownRefresh());
  },
});
