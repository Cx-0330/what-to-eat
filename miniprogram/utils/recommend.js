/**
 * 推荐引擎 —— 纯函数，不调用任何 wx API
 *
 * 这样写的原因：推荐逻辑是整个产品的价值所在，必须能在电脑上用 Node 直接跑测试。
 * 一旦它依赖 wx / getApp()，就只能靠人工点小程序验证，边界情况（候选池被筛空、
 * 近 7 天吃过、同档口连吃）根本测不全。
 *
 * ─── 硬过滤（命中直接排除，绝不用权重补偿）────────────────────────────
 *   过敏原命中       ← 这条永远不放松，安全底线
 *   辣度 > 上限
 *   价格 > 预算
 *   主食在黑名单
 *   命中反向口味标签（avoidTags）
 *   餐段不含（早上去不掉只在中午卖的菜）
 *   停售（available = 否）
 *
 * ─── 打分 ──────────────────────────────────────────────────────────
 *   score = 口味标签匹配(W.LIKE)
 *         - 近 7 天吃过同一道菜(W.RECENT_SAME_DISH)
 *         - 近 7 天吃过同一档口(W.RECENT_SAME_STALL × 次数)
 *         + 菜品基础权重偏离(W.WEIGHT_BIAS)
 *         + 随机扰动(W.RANDOM)
 *
 * ─── 输出 ──────────────────────────────────────────────────────────
 *   1 主推 + 2 备选，其余折叠。列表式推荐 = 没解决用户的纠结。
 */

/** 权重表 —— 调参只改这里，不要在公式里写魔法数字 */
const W = {
  LIKE: 2.4,              // 口味标签命中（满分，命中越多越接近）
  RECENT_SAME_DISH: 3.2,  // 近 7 天吃过同一道菜：扣得比分高还狠
  RECENT_SAME_STALL: 1.4, // 近 7 天吃过同档口（每出现一次）
  RECENT_DAYS: 7,         // 「近 N 天」窗口
  WEIGHT_BIAS: 1.0,       // 菜品 weight 偏离 1.0 的放大系数
  RANDOM: 0.9,            // 随机扰动上限：保证「换一个」每次不同
};

/** 放松顺序：每次忽略一组硬过滤条件，过敏原永不放松 */
const RELAX_TIERS = [
  [],                                        // 0 严格
  ['avoidTag'],                              // 1 放开反向口味
  ['avoidTag', 'budget'],                    // 2 放开预算
  ['avoidTag', 'budget', 'staple'],          // 3 放开主食黑名单
  ['avoidTag', 'budget', 'staple', 'spicy'], // 4 放开辣度
  // （'meal' 已从放松链移除，2026-11-13：餐段改为页面上可选的多选 tag，不再按钟点硬过滤）
];

/**
 * 「本次筛选」（narrow）—— 用户在这一页上临时点的条件。
 *
 * 与口味档案的根本区别：**narrow 永不放松**。
 *   档案里的「我吃不了辣」是长期偏好，筛空了可以放宽一级让他有得吃；
 *   但用户今天手点的「就要 10 块以内」如果被悄悄放宽，等于没听他的话 ——
 *   那比筛空更糟，因为他会以为自己选的条件生效了，实际推荐超出预算的菜。
 *   所以 narrow 一旦筛空，页面必须如实说「没有符合条件的菜」，并提供一键取消。
 *
 * 字段（全部可选，缺省=不筛）：
 *   budget        数字，0 或省略=不限
 *   maxSpicy      0-3
 *   meat          '荤'|'素'|'荤素'，省略=不限
 *   avoidStaples  ['饭'|'面'|'粉'|'粥']，会与档案里的避主食合并
 *   flavors       风味标签（清淡/重口/重辣/酸甜/家常/下饭…），多选，命中任一即可
 *   eats          吃法标签（汤面/凉菜/热乎/饱腹/解馋…），多选，命中任一即可
 *
 * 已移除的两个条件（应本人要求，2026-11-04）：
 *   楼层 floor —— 与食物风味无关，是把"找饭"变成"找地点"；
 *   热量 maxCalories —— 与风味无关，学生不会按千卡选饭，且面板因此变得过长。
 *   现在筛选只围绕「吃什么味道 / 怎么吃 / 不吃什么 / 花多少钱」。
 */

// ─────────────────────────────────────────────── 工具

/** 云端 CSV 导入后多值字段是字符串 'a|b'，本地 demo 数据可能是数组。两种都吃 */
function parseMulti(v) {
  if (Array.isArray(v)) return v.filter((x) => x !== '' && x != null);
  if (typeof v !== 'string') return [];
  return v.split('|').map((s) => s.trim()).filter(Boolean);
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** 'YYYY-MM-DD'，用本地时区，避免 UTC 偏移把晚上 8 点算成前一天 */
function dateKey(d) {
  const dt = d instanceof Date ? d : new Date(d);
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

/** 两个日期差的自然日数（正数 = b 比 a 晚） */
function dayDiff(aKey, bKey) {
  const a = new Date(`${aKey}T00:00:00`);
  const b = new Date(`${bKey}T00:00:00`);
  return Math.round((b - a) / 86400000);
}

/** 按当前小时推断餐段：<10 早，10–15 中，其余晚 */
function mealOfHour(hour) {
  const h = Number.isFinite(hour) ? hour : new Date().getHours();
  if (h < 10) return '早';
  if (h < 15) return '中';
  return '晚';
}

function mealLabel(m) {
  return { 早: '早餐', 中: '午餐', 晚: '晚餐' }[m] || m;
}

/** 菜品是否在该餐段供应 */
function serveAtMeal(dish, meal) {
  if (!meal) return true;
  return parseMulti(dish.meal).includes(meal);
}

/**
 * 从 location 里取楼层数字。
 * 真实数据形如 '2楼东侧' / '4楼' / '1楼中央'，全是阿拉伯数字开头。
 * 取不到返回 ''，这样"按楼层筛"遇到脏数据时不会把所有菜都排除掉。
 */
function floorOf(dish) {
  const m = String((dish && dish.location) || '').match(/^(\d+)\s*楼/);
  return m ? m[1] : '';
}

// ─────────────────────────────────────────────── 硬过滤

/**
 * 单条菜品是否通过硬过滤。
 * @returns {null|string} null=通过；字符串=被排除的原因码
 */
function rejectReason(dish, profile, ctx, ignore) {
  const ig = ignore || [];
  const narrow = (ctx && ctx.narrow) || {};

  // 停售：永不放松
  if (dish.available === '否' || dish.available === false) return 'soldout';

  // 审核状态（UGC，2026-12）：只有已通过审核的菜能进候选池。
  // 这是纵深防御的最后一层 —— 读取层已经只查 approved，这里再挡一次，
  // 防止有人绕过读取层直接喂数据（测试 / 缓存 / 未来的其他入口）。
  // 旧数据没有 status 字段，视为已通过（迁移函数会补齐）。
  if (dish.status && dish.status !== 'approved') return 'unapproved';

  // 过敏原：永不放松。'无' 表示确实不含
  if (!ig.includes('allergen')) {
    const dishAlg = parseMulti(dish.allergens).filter((a) => a !== '无');
    const userAlg = (profile.allergens || []);
    if (dishAlg.some((a) => userAlg.includes(a))) return 'allergen';
  }

  // ─── 以下是「本次筛选」，永不放松（理由见 RELAX_TIERS 上方的注释）───

  // 本次预算：优先级高于档案预算，取更严的那个
  {
    const nb = num(narrow.budget, 0);
    const pb = num(profile.budget, 0);
    const effective = (nb > 0 && pb > 0) ? Math.min(nb, pb) : (nb > 0 ? nb : pb);
    if (!ig.includes('budget') && effective > 0 && num(dish.price, 0) > effective) {
      return 'budget';
    }
  }

  // 本次辣度：同样取更严的那个
  {
    // 「不限」传进来可能是 null / undefined / ''，这几种都不能当 0 处理
    // （Number(null) === 0，会把「不限」变成「只推不辣的菜」）
    const rawS = narrow.maxSpicy;
    const ns = (rawS !== null && rawS !== undefined && rawS !== '') ? Number(rawS) : NaN;
    const ps = num(profile.maxSpicy, 3);
    const effective = Number.isFinite(ns) ? Math.min(ns, ps) : ps;
    if (!ig.includes('spicy') && num(dish.spicy, 0) > effective) {
      return 'spicy';
    }
  }

  // 本次荤素：荤/素 精确匹配；荤素菜算通用，两类都接受
  if (narrow.meat) {
    const want = narrow.meat;
    const is = dish.meat;
    const ok = is === want || is === '荤素' || want === '荤素';
    if (!ok) return 'meat';
  }

  // 本次距离（2026-11-19 新增）：勾了片区只推该片区，[] = 不限。
  // 与楼层不同：距离档和"走不走得动"直接相关，是学生真实决策的一环。
  if (Array.isArray(narrow.locations) && narrow.locations.length) {
    if (!narrow.locations.includes(dish.location)) return 'location';
  }

  // 热量筛选已移除（与风味无关，且面板因此过长）

  // 本次风味标签：命中任一即可（"想吃清淡"和"想吃酸甜"同时勾就该都能出来）
  if (Array.isArray(narrow.flavors) && narrow.flavors.length) {
    const tags = parseMulti(dish.tags);
    const hitCount = tags.filter((t) => narrow.flavors.includes(t)).length;
    // 只要命中数 > 0 就算通过；全都不含则排除
    if (hitCount === 0) return 'flavorTag';
  }

  // 本次吃法标签：同样命中任一即可，与 flavors 是"且"的关系
  // （既要清淡、又要热乎的 —— 两个条件都满足才留下）
  //
  // 【排他 tag（2026-11-15）】小吃 / 甜点 / 奶茶 / 烤肉 是「点名要」的排他项：
  // 勾了其中任何一个 → 只推这类（比如勾「奶茶」就只出抹茶麻薯，不再混正餐）；
  // 一个都没勾 → 这几类完全不出现（默认场景是"找一顿正经饭"，奶茶小吃不该混进主推）。
  // 与 flavors/eats 的"命中任一"不同：排他项之间是"或"，但它们与其它条件是"独占"。
  {
    const EXCLUSIVE = ['小吃', '甜点', '奶茶', '烤肉'];
    const eats = Array.isArray(narrow.eats) ? narrow.eats : [];
    const pickedExclusive = eats.filter((t) => EXCLUSIVE.includes(t));
    const tags = parseMulti(dish.tags);
    const hasExclusive = tags.some((t) => EXCLUSIVE.includes(t));

    if (pickedExclusive.length) {
      // 勾了排他项：必须命中其一（多选任一），普通吃法标签（热乎/管饱…）不再参与放行
      if (!tags.some((t) => pickedExclusive.includes(t))) return 'eatTag';
    } else {
      // 没勾排他项：排他类菜品整类隐藏；普通吃法条件照旧（勾了才滤）
      if (hasExclusive) return 'eatTag';
      if (eats.length && !tags.some((t) => eats.includes(t))) return 'eatTag';
    }
  }

  // 本次楼层：已移除（楼层与食物风味无关，见文件头注释）

  // 本次排除主食：与档案里的合并。
  // 「都可以吃」（STAPLE_ALL，2026-11-14 新增万能牌）= 本组明确不排除任何主食：
  //   narrow 里勾了它 → 本次的黑名单作废（但不能越过档案里的长期忌口）；
  //   它是排他选项，normalizeNarrow 已保证勾它时 avoidStaples 只含它自己。
  {
    const narrowStaples = narrow.avoidStaples || [];
    const allEatable = narrowStaples.includes('都可以吃');
    const avoid = allEatable
      ? (profile.avoidStaples || [])
      : (profile.avoidStaples || []).concat(narrowStaples);
    if (!ig.includes('staple') && avoid.length && avoid.includes(dish.staple)) {
      return 'staple';
    }
  }

  // 餐段（2026-11-13 改：不再按钟点硬过滤。ctx.meal 现在是「用户点选的餐段
  // 多选（早/中/晚）」，空数组 = 不按餐段筛，任何时段都能看到全部在售菜品。
  // 只有用户明确勾了餐段才过滤 —— 想吃早餐菜晚上也能选到。）
  if (!ig.includes('meal') && Array.isArray(ctx.meal) && ctx.meal.length
      && !ctx.meal.some((m) => serveAtMeal(dish, m))) {
    return 'meal';
  }

  // 不想吃的主食（已并入上面的合并逻辑，这里不再重复判断）

  // 反向口味标签
  if (!ig.includes('avoidTag')) {
    const avoidTags = profile.avoidTags || [];
    if (avoidTags.length) {
      const tags = parseMulti(dish.tags);
      if (tags.some((t) => avoidTags.includes(t))) return 'avoidTag';
    }
  }

  return null;
}

const REASON_LABELS = {
  soldout: '已停售',
  unapproved: '还没通过审核',
  allergen: '含你的忌口',
  meal: '你勾的餐段不供应',
  location: '不在你选的片区',
  spicy: '超过辣度上限',
  budget: '超出预算',
  staple: '是你不吃的主食',
  avoidTag: '命中你不想吃的口味',
  meat: '荤素不符本次筛选',
  flavorTag: '不是你选的风味',
  eatTag: '不是你想的吃法',
};

/** 属于「本次筛选」的原因码 —— 这些不会出现在放宽提示里，因为根本不放松。
 * 放宽提示的「可放松项」在 RELAX_TIERS 里显式列举（白名单），所以这里无需再用
 * 减法去区分哪些属于 narrow —— 窄条件永不放松，filterDishes 直接不把它放进
 * 任何 RELAX_TIERS 即可。 */

/**
 * 过滤整个菜品库。
 * @param {object} [opts] { ignoreReasons: string[], excludeIds: string[] }
 * @returns {{kept: object[], dropped: object[], counts: object}}
 */
function filterDishes(dishes, profile, ctx, opts) {
  const o = opts || {};
  const ignore = o.ignoreReasons || [];
  const excludeIds = o.excludeIds || [];
  const kept = [];
  const dropped = [];
  const counts = {};

  for (const dish of dishes || []) {
    if (!dish || !dish.id) continue;
    // 上一轮已推荐的菜不再出现（「换一个」要真的换一个）
    if (excludeIds.includes(dish.id)) continue;

    const reason = rejectReason(dish, profile, ctx, ignore);
    if (reason) {
      counts[reason] = (counts[reason] || 0) + 1;
      dropped.push({ id: dish.id, name: dish.name, reason });
    } else {
      kept.push(dish);
    }
  }

  return { kept, dropped, counts };
}

// ─────────────────────────────────────────────── 打分

/**
 * 给一道菜打分，同时产出「推荐理由」（UI 上要写人话，不能只给数字）。
 * @param {object} ctx 需含 recentIds:Set, stallCounts:Map, rng:function
 * @returns {{score:number, why:string[]}}
 */
function scoreDish(dish, profile, ctx) {
  const why = [];
  let score = 0;

  // 1) 口味匹配
  const likes = profile.likeTags || [];
  const tags = parseMulti(dish.tags);
  const hit = tags.filter((t) => likes.includes(t));

  if (likes.length) {
    // 分母取 min(喜欢数, 3)：喜欢 10 个标签的人不该因为某道菜只命中 2 个而被打低
    const denom = Math.max(1, Math.min(likes.length, 3));
    const ratio = Math.min(hit.length / denom, 1);
    score += W.LIKE * ratio;
    if (hit.length) {
      why.push(`对口：${hit.slice(0, 3).join('·')}`);
    } else {
      why.push('口味上没有直接命中');
    }
  }

  // 2) 防腻：近 N 天吃过同一道菜
  const recentIds = ctx.recentIds || new Set();
  if (recentIds.has(dish.id)) {
    score -= W.RECENT_SAME_DISH;
    why.push('最近吃过，降权');
  }

  // 3) 防腻：近 N 天吃过同一档口
  const stallCounts = ctx.stallCounts || new Map();
  const stallHits = stallCounts.get(dish.stall) || 0;
  if (stallHits > 0) {
    score -= W.RECENT_SAME_STALL * Math.min(stallHits, 2);
    if (stallHits >= 2) why.push(`${dish.stall} 最近连吃多次`);
  }

  // 4) 菜品基础权重（你可以在 CSV 里给招牌菜调 1.2–1.3，清库存的调 0.8）
  const weight = num(dish.weight, 1);
  score += (weight - 1) * W.WEIGHT_BIAS;

  // 5) 随机扰动：没有它，同一时刻两次打开结果一模一样，用户会觉得「它没在思考」
  const rng = ctx.rng || Math.random;
  score += rng() * W.RANDOM;

  // 6) 兜底理由：用户没填口味（冷启动）时 why 会是空的，
  //    页面上就是一片空白，用户会觉得"它什么也没说"。这里用客观事实补一条。
  if (!why.length) {
    const price = num(dish.price, 0);
    const budget = num(profile.budget, 0);
    const bits = [];
    if (budget > 0 && price <= budget) bits.push(`¥${price}，在预算内`);
    else if (price > 0) bits.push(`¥${price}`);
    if (dish.stall) bits.push(dish.stall);
    if (num(dish.spicy, 0) === 0) bits.push('不辣');
    why.push(bits.length ? bits.join(' · ') : '今天轮到它了');
  }

  return { score, why };
}

/** 从吃过记录里算出「近 N 天」的两组信号 */
function buildRecentSignals(records, ctx) {
  const today = ctx.now ? dateKey(ctx.now) : dateKey(new Date());
  const recentIds = new Set();
  const stallCounts = new Map();

  for (const r of records || []) {
    if (!r) continue;
    const key = r.dateKey || (r.date ? dateKey(r.date) : null);
    if (!key) continue;
    const diff = dayDiff(key, today);
    // diff<0 是未来日期（脏数据），也当作近期处理，避免重复推荐
    if (diff > W.RECENT_DAYS - 1) continue;
    if (diff < 0) continue;

    if (r.dishId) recentIds.add(r.dishId);
    if (r.stall) {
      stallCounts.set(r.stall, (stallCounts.get(r.stall) || 0) + 1);
    }
  }

  return { recentIds, stallCounts };
}

/** 给 records 补上 stall（records 里可能只存了 dishId） */
function enrichRecords(records, dishes) {
  const byId = new Map((dishes || []).map((d) => [d.id, d]));
  return (records || []).map((r) => {
    if (!r) return r;
    if (r.stall) return r;
    const d = byId.get(r.dishId);
    return Object.assign({}, r, {
      stall: d ? d.stall : '',
      dateKey: r.dateKey || (r.date ? dateKey(r.date) : null),
    });
  });
}

/** 是否真的设了「本次筛选」（全空 = 没筛，页面上不该显示"已筛选"） */
function hasActiveNarrow(narrow) {
  const n = narrow || {};
  // 注意：不能用 Number.isFinite(Number(n.maxSpicy)) 判断。
  // Number(null) === 0 且 isFinite 为真，「不限」（null）会被误判成「辣度=0 已筛选」。
  // 必须显式排除 null / undefined / '' 这三种"没设"的情况。
  const numSet = (v) => v !== null && v !== undefined && v !== ''
    && Number.isFinite(Number(v));

  const spicySet = numSet(n.maxSpicy);

  // meals（2026-11-13 改）：默认勾「中|晚」是产品默认，不算用户主动筛选；
  // 只有勾了早餐、或全不勾（走全时段）才算动过这个条件。
  const dm = ['中', '晚'];
  const mealsTouched = !Array.isArray(n.meals)
    ? false
    : n.meals.length !== dm.length || !dm.every((m) => n.meals.includes(m));

  return (num(n.budget, 0) > 0)
    || spicySet
    || Boolean(n.meat)
    || mealsTouched
    || (Array.isArray(n.locations) && n.locations.length > 0)
    || (Array.isArray(n.avoidStaples) && n.avoidStaples.length > 0)
    || (Array.isArray(n.flavors) && n.flavors.length > 0)
    || (Array.isArray(n.eats) && n.eats.length > 0);
}

// ─────────────────────────────────────────────── 主入口

/**
 * 生成推荐。
 *
 * @param {object[]} dishes  菜品库
 * @param {object}   profile 口味档案（utils/store.js 的结构）
 * @param {object[]} records 吃过记录
 * @param {object}   ctx     { meal?, excludeIds?, now?, rng?, ignoreReasons? }
 * @returns {{
 *   ok: boolean,
 *   main: object|null, alts: object[], others: object[],
 *   total: number, kept: number, tier: number, relaxed: string[],
 *   counts: object, why:'', message: ''
 * }}
 */
function recommend(dishes, profile, records, ctx) {
  const c = Object.assign({}, ctx || {});
  // 餐段语义（2026-11-13 改）：用户在 narrow.meals 里勾选的餐段多选（['早','中','晚']）。
  // 兼容两种入参：c.meal（数组，页面 compute 传）或 narrow.meals（直接调引擎）。
  // 都没有 = 不按餐段筛（任何时段都能选所有菜）。旧的 mealOfHour 按钟点推断
  // 只保留作展示文案兜底。
  const narrow = c.narrow || {};
  const nMeals = Array.isArray(narrow.meals) ? narrow.meals : null;
  const meal = Array.isArray(c.meal) && c.meal.length
    ? c.meal
    : (nMeals !== null ? nMeals : []);
  const mealText = meal.length
    ? meal.map((m) => mealLabel(m)).join('、')
    : '不限餐段';
  const ctxFull = {
    meal,
    narrow,
    recentIds: new Set(),
    stallCounts: new Map(),
    rng: c.rng || Math.random,
    now: c.now || new Date(),
  };

  const enriched = enrichRecords(records, dishes);
  const sig = buildRecentSignals(enriched, ctxFull);
  ctxFull.recentIds = sig.recentIds;
  ctxFull.stallCounts = sig.stallCounts;

  const total = (dishes || []).filter((d) => d && d.id).length;
  const excludeIds = c.excludeIds || [];

  // 逐层放松，直到筛出东西为止。过敏原永远不放松（它不在任何 RELAX_TIERS 里）
  let tier = 0;
  let result = null;

  const tiers = c.ignoreReasons
    ? [c.ignoreReasons]
    : RELAX_TIERS;

  // 关键：如果用户设了「本次筛选」，先做一次最严格（零放松）的过滤。
  // 只要这一层有结果，就用它 —— 绝不能为了「凑出东西」把用户手点的条件放开。
  // 逐层放松是为了"档案太紧"这种情况兜底，不是用来无视用户当场的明确要求。
  const hasNarrow = hasActiveNarrow(narrow);

  if (hasNarrow) {
    const strict = filterDishes(dishes, profile, ctxFull, {
      ignoreReasons: [],
      excludeIds,
    });
    if (strict.kept.length > 0) {
      return buildResult(strict, 0, [], {
        dishes, profile, ctxFull, meal, total, narrow, hasNarrow,
      });
    }
    // 严格层为空 → 如实报告"没有符合条件的菜"，不做任何放松
    const why = Object.keys(strict.counts)
      .filter((k) => strict.counts[k] > 0)
      .sort((a, b) => strict.counts[b] - strict.counts[a])
      .slice(0, 2)
      .map((k) => `${REASON_LABELS[k] || k} ${strict.counts[k]} 道`)
      .join('，');
    return {
      ok: false, main: null, alts: [], others: [],
      total, kept: 0, tier: 0, relaxed: [], counts: strict.counts,
      narrow, narrowed: true,
      message: `按你这次的筛选条件，${total} 道菜里没有可推的${why ? `（${why}）` : ''}。`
        + '可以点「清除筛选」回到不限条件。',
      why: '',
    };
  }

  for (let i = 0; i < tiers.length; i++) {
    const f = filterDishes(dishes, profile, ctxFull, {
      ignoreReasons: tiers[i],
      excludeIds,
    });
    result = f;
    tier = i;
    if (f.kept.length > 0) break;
  }

  const kept = (result && result.kept) || [];
  const counts = (result && result.counts) || {};
  const relaxed = tiers[tier] || [];

  if (!kept.length) {
    const dropped = (result && result.dropped) || [];
    const allDroppedByAllergen = dropped.length > 0
      && dropped.every((d) => d.reason === 'allergen' || d.reason === 'soldout');

    let message;
    if (total === 0) {
      message = '菜品库是空的。请先导入 data/菜单模板.csv 到云数据库 dishes 集合。';
    } else if (allDroppedByAllergen) {
      message = `全部 ${dropped.length} 道菜都含你的忌口或已停售，没有可推的。`
        + '请到口味设置里确认忌口是否选错。';
    } else {
      const mealBit = (Array.isArray(meal) && meal.length)
        ? `在「${meal.map((m) => mealLabel(m)).join('、')}」餐段`
        : '';
      message = `菜品库 ${total} 道，${mealBit}全部被过滤掉了。`
        + '可能是预算/主食限制太紧，或没录这些餐段的菜。';
    }

    return {
      ok: false, main: null, alts: [], others: [],
      total, kept: 0, tier: 0, relaxed: [], counts,
      narrow, narrowed: false,
      message, why: '',
    };
  }

  return buildResult(result, tier, relaxed, {
    dishes, profile, ctxFull, meal, total, narrow, hasNarrow,
  });
}

/**
 * 把过滤结果整理成页面直接可用的结构（打分、排序、切分主推/备选/折叠）。
 * 抽成函数是因为「有本次筛选」和「无本次筛选」两条路径都要用到它。
 */
function buildResult(result, tier, relaxed, env) {
  const { dishes, profile, ctxFull, meal, total, narrow, hasNarrow } = env;

  const kept = (result && result.kept) || [];
  const counts = (result && result.counts) || {};

  // 打分并排序
  const scored = kept.map((dish) => {
    const { score, why } = scoreDish(dish, profile, ctxFull);
    return { dish, score, why };
  });
  scored.sort((a, b) => b.score - a.score);

  const main = scored[0];
  const alts = scored.slice(1, 3);
  const others = scored.slice(3, 9);

  // 给 UI 用的扁平结构（WXML 里不要做运算）
  const shape = (s) => ({
    id: s.dish.id,
    name: s.dish.name,
    stall: s.dish.stall,
    location: s.dish.location,
    price: s.dish.price,
    spicy: s.dish.spicy,
    spicyText: ['不辣', '微辣', '中辣', '重辣'][num(s.dish.spicy, 0)] || '不辣',
    meat: s.dish.meat,
    staple: s.dish.staple,
    tags: parseMulti(s.dish.tags),
    note: s.dish.note || '',
    calories: s.dish.calories,
    // UGC 附加字段：图片是 cloud:// fileID，<image src> 可直接渲染；
    // ugc 标记用于页面上区分「同学投稿」与「开发者录入」。
    image: s.dish.image || '',
    isUgc: Boolean(s.dish.ugc),
    why: s.why,
    score: Math.round(s.score * 100) / 100,
  });

  const out = {
    ok: true,
    total,
    kept: kept.length,
    tier,
    relaxed,
    counts,
    narrow,
    narrowed: hasNarrow,
    meal,
    mealText: (Array.isArray(meal) && meal.length)
      ? meal.map((m) => mealLabel(m)).join('、')
      : '不限餐段',
    main: shape(main),
    alts: alts.map(shape),
    others: others.map(shape),
    message: '',
    why: '',
  };

  if (relaxed.length) {
    // 只说「档案里那些长期条件」被放宽了，别把本次筛选混进去
    out.message = `档案里的条件太紧，已放宽「${
      relaxed.map((r) => REASON_LABELS[r] || r).join('、')
    }」才凑出结果。`;
  }

  return out;
}

module.exports = {
  W,
  RELAX_TIERS,
  REASON_LABELS,
  parseMulti,
  dateKey,
  dayDiff,
  mealOfHour,
  mealLabel,
  serveAtMeal,
  floorOf,
  rejectReason,
  filterDishes,
  scoreDish,
  buildRecentSignals,
  enrichRecords,
  hasActiveNarrow,
  recommend,
};
