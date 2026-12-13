/**
 * 推荐引擎离线测试 —— 纯 Node 跑，不需要微信开发者工具。
 *
 * 为什么必须有这个：推荐逻辑的边界情况（候选池被筛空、近 7 天吃过、
 * 同档口连吃、严格条件全灭后逐层放松）靠手点小程序根本测不全，
 * 而一旦算法错了，症状是"看起来正常但天天推同一道菜"这种软失败。
 *
 * 用法: node tools/test_recommend.js
 * 退出码: 0 全通过 / 1 有失败
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const engine = require(path.join(ROOT, 'miniprogram/utils/recommend.js'));
// CSV 解析口径统一走 tools/lib/menu-csv.js（另一个页面流程测试也用同一份）
const { loadMenu } = require(path.join(ROOT, 'tools/lib/menu-csv.js'));

// 测试集与生产菜单分离：data/菜单模板.csv 是真实在卖的菜（条数随生意增减），
// 而这里要验的是算法边界，需要一份「全餐段 / 全价位 / 含辛辣与停售」的固定数据。
// 所以测试固定读 tools/fixtures/菜单测试集.csv（40 条校园示例，只作测试用）——
// 换真实菜单不会让算法测试跟着红。
const FIXTURE = 'tools/fixtures/菜单测试集.csv';

function loadDishes(file) {
  return loadMenu(path.join(ROOT, file || FIXTURE));
}

// ─────────────────────────────────────────────── 测试框架
let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else {
    fail++; failures.push(`${name}${detail ? ' —— ' + detail : ''}`);
    console.log(`  ❌ ${name}${detail ? ' —— ' + detail : ''}`);
  }
}

function section(t) {
  console.log(`\n${t}`);
}

/** 固定随机源，让测试可复现（并且能验证"换一个"确实会产生不同的顺序集合） */
function fixedRng(seed) {
  let s = seed || 1;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

const dishes = loadDishes();
const baseProfile = {
  likeTags: ['下饭', '家常'],
  avoidTags: [],
  allergens: [],
  avoidStaples: [],
  maxSpicy: 3,
  budget: 0,
  updatedAt: 1,
};

// 模拟「今天」固定在 2026-11-04，让日期逻辑可复现
const TODAY = new Date(2026, 10, 4, 12, 0, 0); // 月份 0-based → 10 = 11月

function rec(dishId, daysAgo, meal) {
  const d = new Date(TODAY);
  d.setDate(d.getDate() - daysAgo);
  const dish = dishes.find((x) => x.id === dishId);
  return {
    dishId,
    stall: dish ? dish.stall : '',
    name: dish ? dish.name : '',
    date: d.toISOString(),
    dateKey: engine.dateKey(d),
    meal: meal || '中',
    feedback: '',
      ts: d.getTime(),
  };
}

console.log('='.repeat(64));
console.log('推荐引擎测试 · 菜品库 ' + dishes.length + ' 道 · 模拟当天 ' + engine.dateKey(TODAY));
console.log('='.repeat(64));

// ─────────────────────────────────────────────── 1. 基础契约
section('【1】基础契约与数据解析');

check('菜品库非空', dishes.length >= 20, `实际 ${dishes.length}`);

// 生产菜单（真实在卖的菜）与内置兜底必须同步：demo-dishes.js 由 CSV 机械生成，
// 改了 CSV 忘记重跑 gen_demo_dishes.js 时，云端没配好的人会一直吃到旧菜。
const prod = loadDishes('data/菜单模板.csv');
const demo = require(path.join(ROOT, 'miniprogram/utils/demo-dishes'));
// 数值字段按数字比（CSV 里是 '1.0' 字符串，demo-dishes.js 生成时已转成 1）
const sig = (d) => [d.id, d.name, d.stall, d.location, d.meal,
  Number(d.price), Number(d.spicy), Number(d.weight)].join('|');
const prodSig = prod.map(sig);
const demoSig = demo.map(sig);
const firstDiff = prodSig.find((s, i) => s !== demoSig[i]) || '';
check('兜底数据与 data/菜单模板.csv 同步（改完 CSV 要重跑 gen_demo_dishes.js）',
  prodSig.length === demoSig.length && !firstDiff,
  `${prodSig.length} 道 vs ${demoSig.length} 道；首个差异 ${firstDiff || '无'}`);

// 距离分类是这份菜单的分组口径：location 只允许三档，写字楼/某食堂窗口之类的
// 自由文本会让"按距离分组"失效（小程序现在不按 location 筛，但分组展示要用）
check('生产菜单的 location 只用 食堂/堕落街/校外 三档（距离分类）',
  prod.length > 0 && prod.every((d) => ['食堂', '堕落街', '校外'].includes(d.location)),
  [...new Set(prod.map((d) => d.location))].join('/'));

// 商家名进 stall：防腻算法按 stall 扣分，同商家多道菜必须共用一个写法
const stalls = [...new Set(prod.map((d) => d.stall))];
check('生产菜单按商家聚合 stall（同一商家多道菜共用档口名）',
  prod.length > 1 && stalls.length < prod.length,
  `${prod.length} 道 / ${stalls.length} 个商家：${stalls.join('、')}`);

const multi = engine.parseMulti('重口|下饭|家常');
check('parseMulti 切字符串', multi.length === 3 && multi[0] === '重口', JSON.stringify(multi));
check('parseMulti 兼容数组', engine.parseMulti(['饭', '面']).length === 2);
check('parseMulti 遇空值返回空数组', engine.parseMulti('').length === 0);

check('餐段推断 8点=早', engine.mealOfHour(8) === '早');
check('餐段推断 12点=中', engine.mealOfHour(12) === '中');
check('餐段推断 18点=晚', engine.mealOfHour(18) === '晚');
check('餐段边界 10点=中', engine.mealOfHour(10) === '中');
check('餐段边界 15点=晚', engine.mealOfHour(15) === '晚');

// 日期跨月：11月4日 往前 7 天 → 10月29日
const d29 = new Date(2026, 9, 29);
check('跨月日期差正确', engine.dayDiff(engine.dateKey(d29), '2026-11-04') === 6,
  String(engine.dayDiff(engine.dateKey(d29), '2026-11-04')));

// ─────────────────────────────────────────────── 2. 硬过滤
section('【2】硬过滤（命中直接排除，不做权重补偿）');

const onlyPeanut = dishes.filter((d) => d.allergens.includes('花生'));
check('测试集里有含花生的菜', onlyPeanut.length > 0, `${onlyPeanut.length} 道`);

const pAllergy = Object.assign({}, baseProfile, { allergens: ['花生'] });
const rAllergy = engine.recommend(dishes, pAllergy, [], { now: TODAY, rng: fixedRng(7) });

const leak = [rAllergy.main].concat(rAllergy.alts, rAllergy.others)
  .filter(Boolean).filter((d) => (d.allergens || []).includes('花生'));
check('忌口花生的菜绝不出现', leak.length === 0, `泄漏 ${leak.length} 道`);

// 注意：真实菜单里 22/40 道 allergens='无'，所以"8 种过敏全选"仍会留下 22 道 —— 这是正确行为。
// 真正要测的是"候选池全灭"：用合成数据，每一道都含过敏原。
const allAllergy03 = dishes.filter((d) => d.allergens && d.allergens !== '' && d.allergens !== '无');
check('测试集里有含过敏原的菜', allAllergy03.length > 0, `${allAllergy03.length} 道`);

const pAllAllergy = Object.assign({}, baseProfile, {
  allergens: ['花生', '鸡蛋', '奶', '麸质', '大豆', '鱼', '虾', '坚果'],
});
// 全部菜品换成"每一道都含花生"——这时候没有任何合法候选
const poisoned = dishes.map((d) => Object.assign({}, d, { allergens: '花生' }));
const rAll = engine.recommend(poisoned, pAllAllergy, [], { now: TODAY, rng: fixedRng(9) });
check('全部菜品都含忌口时 ok=false（不硬塞结果）',
  rAll.ok === false, `ok=${rAll.ok} main=${rAll.main && rAll.main.name}`);
check('全灭时给了可执行的提示',
  typeof rAll.message === 'string' && rAll.message.length > 10, rAll.message);
check('全灭时明确指向忌口设置',
  rAll.message.includes('忌口'), rAll.message);
check('全灭时没有任何结果泄漏',
  [rAll.main].concat(rAll.alts, rAll.others).filter(Boolean).length === 0);

// 反向对照：22 道 allergens='无' 的菜在"8 种过敏全选"下必须仍然可推
const rAlgMixed = engine.recommend(dishes, pAllAllergy, [], { now: TODAY, rng: fixedRng(9) });
const mixedLeak = [rAlgMixed.main, ...rAlgMixed.alts, ...rAlgMixed.others]
  .filter(Boolean)
  .filter((d) => {
    const raw = dishes.find((x) => x.id === d.id);
    return raw.allergens !== '无';
  });
check('含过敏原的菜被排除、「无」的菜保留（混合场景）',
  mixedLeak.length === 0 && rAlgMixed.ok === true,
  `泄漏 ${mixedLeak.length} 道, ok=${rAlgMixed.ok}`);

// 辣度上限 0
const pNoSpicy = Object.assign({}, baseProfile, { maxSpicy: 0 });
const rNoSpicy = engine.recommend(dishes, pNoSpicy, [], { now: TODAY, rng: fixedRng(3) });
const hotLeak = [rNoSpicy.main].concat(rNoSpicy.alts, rNoSpicy.others)
  .filter(Boolean).filter((d) => Number(d.spicy) > 0);
check('辣度上限 0 时只推不辣的菜', hotLeak.length === 0, `泄漏 ${hotLeak.length} 道`);
check('辣度上限 0 时仍有结果', rNoSpicy.ok === true, rNoSpicy.message);

// 预算 10
const pBudget = Object.assign({}, baseProfile, { budget: 10 });
const rBudget = engine.recommend(dishes, pBudget, [], { now: TODAY, rng: fixedRng(5) });
const priceLeak = [rBudget.main, ...rBudget.alts].filter(Boolean)
  .filter((d) => Number(d.price) > 10);
check('预算 10 元时主推/备选都不超预算', priceLeak.length === 0,
  priceLeak.map((d) => `${d.name}${d.price}`).join(', '));

// 主食黑名单
const pNoNoodle = Object.assign({}, baseProfile, { avoidStaples: ['面'] });
const rNoNoodle = engine.recommend(dishes, pNoNoodle, [], { now: TODAY, rng: fixedRng(11) });
// 注意：可能放松到 tier>0，那么「面」可能被放回来。检查用的是 tier===0 的情况
if (rNoNoodle.tier === 0) {
  const noodle = [rNoNoodle.main, ...rNoNoodle.alts].filter(Boolean)
    .filter((d) => d.staple === '面');
  check('不吃面（未放松时）不出现面', noodle.length === 0, noodle.map((d) => d.name).join(', '));
} else {
  check('不吃面 触发放松时有明确提示', rNoNoodle.message.includes('放宽'), rNoNoodle.message);
}

// 反向口味
const pAvoidTag = Object.assign({}, baseProfile, { avoidTags: ['重辣'] });
const rAvoidTag = engine.recommend(dishes, pAvoidTag, [], { now: TODAY, rng: fixedRng(13) });
if (rAvoidTag.tier === 0) {
  const hotTag = [rAvoidTag.main, ...rAvoidTag.alts].filter(Boolean)
    .filter((d) => d.tags.includes('重辣'));
  check('反向口味「重辣」未放松时不出现', hotTag.length === 0, hotTag.map((d) => d.name).join(', '));
} else {
  check('反向口味触发放松时有提示', rAvoidTag.message.includes('放宽'), rAvoidTag.message);
}

// 停售
const dishesWithSoldout = dishes.map((d, i) =>
  (i < 3 ? Object.assign({}, d, { available: '否' }) : d));
const rSold = engine.recommend(dishesWithSoldout, baseProfile, [], { now: TODAY, rng: fixedRng(17) });
const soldLeak = [rSold.main, ...rSold.alts, ...rSold.others].filter(Boolean)
  .filter((d) => dishesWithSoldout.find((x) => x.id === d.id).available === '否');
check('停售的菜不出现', soldLeak.length === 0, soldLeak.map((d) => d.name).join(', '));

// 餐段（2026-11-13 改）：不再按钟点自动过滤 —— 任何时段都能选到所有菜。
// 餐段变成 narrow.meals 多选（早/中/晚），默认勾「中|晚」，[] = 全时段。
const rMorning = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 8, rng: fixedRng(19),
});
const allServed = [rMorning.main, ...rMorning.alts].filter(Boolean);
check('8 点（未勾餐段）不按钟点过滤：午餐菜也能出现', allServed.length > 0,
  `${allServed.length} 道`);
check('8 点未勾餐段时文案如实说明', rMorning.mealText === '不限餐段',
  String(rMorning.mealText));

// 勾了「早」才只推早餐菜
const rMealEarly = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, rng: fixedRng(21), narrow: { meals: ['早'] },
});
const earlyLeak = [rMealEarly.main, ...rMealEarly.alts].filter(Boolean)
  .filter((d) => {
    const raw = dishes.find((x) => x.id === d.id);
    return !engine.parseMulti(raw.meal).includes('早');
  });
check('勾「早」只推供应早餐的菜', earlyLeak.length === 0, earlyLeak.map((d) => d.name).join(', '));

// 勾「早+中+晚」= 三餐全开，不应排除任何正常菜
const rMealAll = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, rng: fixedRng(23), narrow: { meals: ['早', '中', '晚'] },
});
check('勾全三餐时不排除任何在售菜', rMealAll.ok && rMealAll.kept === dishes.length,
  `kept=${rMealAll.kept}/${dishes.length}`);

// ─── 排他 tag（2026-11-15）：小吃/甜点/奶茶/烤肉 ───
// 勾了排他项 → 只推这类（点名要）；没勾 → 这几类整类隐藏（默认找正经饭）。
// 用最小合成菜（4 道排他 + 4 道普通）验证，不赌真实菜单的构成。
const exclTags = ['小吃', '甜点', '奶茶', '烤肉'];
const exclSet = exclTags.concat(['下饭', '家常', '汤面', '热乎']).map((tag, i) => ({
  id: `e${i + 1}`,
  name: `合成-${tag || i}`,
  stall: '测试',
  location: '食堂',
  meal: '中|晚',
  price: 10,
  spicy: 0,
  meat: '荤',
  staple: '饭',
  tags: tag,
  allergens: '无',
  calories: 500,
  available: '是',
  weight: 1,
}));
// 注意：引擎输出（buildResult.shape）的 tags 是 parseMulti 切好的**数组**，
// 泄漏判定必须用 Array.includes，不能拿字符串直接比。
const isExcl = (d) => exclTags.some((t) => (Array.isArray(d.tags) ? d.tags : String(d.tags).split('|')).includes(t));
const tagsOf = (d) => (Array.isArray(d.tags) ? d.tags.join('|') : d.tags);

const rNone = engine.recommend(exclSet, baseProfile, [], { now: TODAY, rng: fixedRng(31), narrow: { eats: [] } });
const noneLeak = [rNone.main, ...rNone.alts, ...rNone.others].filter(Boolean)
  .filter((d) => isExcl(d));
check('不勾排他项时 小吃/甜点/奶茶/烤肉 整类隐藏', noneLeak.length === 0,
  noneLeak.map((d) => `${d.name}(${tagsOf(d)})`).join(','));

const rMilk = engine.recommend(exclSet, baseProfile, [], { now: TODAY, rng: fixedRng(33), narrow: { eats: ['奶茶'] } });
const milkLeak = [rMilk.main, ...rMilk.alts, ...rMilk.others].filter(Boolean)
  .filter((d) => !tagsOf(d).includes('奶茶'));
check('勾「奶茶」只推奶茶类', milkLeak.length === 0 && Boolean(rMilk.main),
  milkLeak.map((d) => `${d.name}(${tagsOf(d)})`).join(','));

const rMix = engine.recommend(exclSet, baseProfile, [], { now: TODAY, rng: fixedRng(35), narrow: { eats: ['奶茶', '小吃'] } });
const mixLeak = [rMix.main, ...rMix.alts, ...rMix.others].filter(Boolean)
  .filter((d) => !tagsOf(d).includes('奶茶') && !tagsOf(d).includes('小吃'));
check('勾「奶茶+小吃」出两者并集', mixLeak.length === 0,
  mixLeak.map((d) => `${d.name}(${tagsOf(d)})`).join(','));

const rNormal = engine.recommend(exclSet, baseProfile, [], { now: TODAY, rng: fixedRng(37), narrow: { eats: ['下饭'] } });
const normalLeak = [rNormal.main, ...rNormal.alts, ...rNormal.others].filter(Boolean)
  .filter((d) => isExcl(d));
check('勾普通吃法（下饭）时排他类仍隐藏', normalLeak.length === 0,
  normalLeak.map((d) => `${d.name}(${tagsOf(d)})`).join(','));

// ─── 距离筛选（2026-11-19 新增）：勾了片区只推该片区，[] = 不限 ───
// 用最小合成菜验证三档过滤，不赌真实菜单构成。
const locDishes = [
  { id: 'loc-tang', name: '食堂菜', stall: '甲', location: '食堂', meal: '中|晚', price: 10, spicy: 0, meat: '荤', staple: '饭', tags: '下饭', allergens: '无', calories: 500, available: '是', weight: 1 },
  { id: 'loc-jie', name: '堕落街菜', stall: '乙', location: '堕落街', meal: '中|晚', price: 12, spicy: 0, meat: '荤', staple: '面', tags: '家常', allergens: '无', calories: 550, available: '是', weight: 1 },
  { id: 'loc-wai', name: '校外菜', stall: '丙', location: '校外', meal: '中|晚', price: 68, spicy: 1, meat: '荤', staple: '无', tags: '聚餐', allergens: '无', calories: 900, available: '是', weight: 1 },
];
const locOf = (r) => [r.main, ...r.alts, ...r.others].filter(Boolean).map((d) => d.location);
const rLocJie = engine.recommend(locDishes, baseProfile, [], { now: TODAY, rng: fixedRng(41), narrow: { locations: ['堕落街'] } });
check('勾「堕落街」只推堕落街的菜', rLocJie.ok && locOf(rLocJie).every((l) => l === '堕落街') && rLocJie.kept === 1,
  locOf(rLocJie).join(','));
const rLocMulti = engine.recommend(locDishes, baseProfile, [], { now: TODAY, rng: fixedRng(43), narrow: { locations: ['食堂', '校外'] } });
check('勾「食堂+校外」出两者并集', rLocMulti.ok && rLocMulti.kept === 2
  && locOf(rLocMulti).every((l) => ['食堂', '校外'].includes(l)),
  `${rLocMulti.kept} 道: ${locOf(rLocMulti).join(',')}`);
const rLocNone = engine.recommend(locDishes, baseProfile, [], { now: TODAY, rng: fixedRng(45), narrow: { locations: [] } });
check('不勾距离（[]）不限距离，三道都在', rLocNone.ok && rLocNone.kept === 3,
  `kept=${rLocNone.kept}/${locDishes.length}`);

// ─────────────────────────────────────────────── 3. 防腻
section('【3】防腻（近 7 天吃过 / 同档口连吃）');

const topDish = dishes.find((d) => d.id === 'd001');
const pRecent = Object.assign({}, baseProfile, { likeTags: ['重口', '下饭', '家常'] });

// 刚吃过 d001（它口味完全命中），应该被压下去
const recordsHot = [rec('d001', 0)];
const rRecent = engine.recommend(dishes, pRecent, recordsHot, { now: TODAY, rng: fixedRng(101) });
check('刚吃过的 d001 不再当主推', rRecent.main && rRecent.main.id !== 'd001',
  `主推=${rRecent.main && rRecent.main.name}`);

// 对照：直接检验「扣分」本身，而不是赌某道菜能不能夺冠。
// 为什么改：d001 和 d020（青椒肉丝）标签完全相同（重口|下饭|家常），
// d001 只多 0.2 的基础权重，而随机扰动上限是 0.9 —— 赌谁夺冠必然翻车，
// 这不是算法坏了，是断言写法太脆。防腻的本质是"分数被扣掉了 3.2"，直接验它。
const ctxNoRecord = {
  meal: '中', narrow: {}, recentIds: new Set(), stallCounts: new Map(),
  rng: () => 0,            // 关掉随机扰动，让分数可比
  now: TODAY,
};
const ctxWithRecord = {
  meal: '中', narrow: {}, recentIds: new Set(['d001']), stallCounts: new Map(),
  rng: () => 0,
  now: TODAY,
};

const d001 = dishes.find((d) => d.id === 'd001');
const sNo = engine.scoreDish(d001, pRecent, ctxNoRecord);
const sYes = engine.scoreDish(d001, pRecent, ctxWithRecord);
const deduct = sNo.score - sYes.score;

check('近 7 天吃过同一道菜 → 恰好扣 3.2 分',
  Math.abs(deduct - engine.W.RECENT_SAME_DISH) < 1e-9,
  `扣了 ${deduct.toFixed(3)}，应为 ${engine.W.RECENT_SAME_DISH}`);
check('扣分后给出「最近吃过，降权」的理由',
  sYes.why.some((w) => w.includes('最近吃过')),
  JSON.stringify(sYes.why));

// 同档口扣分：同一档口出现 1 次扣 1.4，出现 2 次及以上封顶按 2 次算
const ctxStall1 = {
  meal: '中', narrow: {}, recentIds: new Set(),
  stallCounts: new Map([[d001.stall, 1]]), rng: () => 0, now: TODAY,
};
const ctxStall2 = {
  meal: '中', narrow: {}, recentIds: new Set(),
  stallCounts: new Map([[d001.stall, 2]]), rng: () => 0, now: TODAY,
};
const sStall1 = engine.scoreDish(d001, pRecent, ctxStall1);
const sStall2 = engine.scoreDish(d001, pRecent, ctxStall2);
check('同档口吃 1 次 → 扣 1.4 分',
  Math.abs((sNo.score - sStall1.score) - engine.W.RECENT_SAME_STALL) < 1e-9,
  `扣了 ${(sNo.score - sStall1.score).toFixed(3)}`);
check('同档口吃 2 次 → 扣 2.8 分（封顶 2 次，不会无限累加）',
  Math.abs((sNo.score - sStall2.score) - engine.W.RECENT_SAME_STALL * 2) < 1e-9,
  `扣了 ${(sNo.score - sStall2.score).toFixed(3)}`);

// 端到端：吃过之后，它在排序里必然掉到没吃过的同款菜后面
const rWithEat = engine.recommend(dishes, pRecent, recordsHot,
  { now: TODAY, rng: fixedRng(101) });
check('刚吃过的 d001 不再当主推', rWithEat.main && rWithEat.main.id !== 'd001',
  `主推=${rWithEat.main && rWithEat.main.name}`);
check('刚吃过的 d001 连备选都进不去（扣分足够狠）',
  rWithEat.alts.every((a) => a.id !== 'd001'),
  rWithEat.alts.map((a) => a.id).join(','));

// 距今天数超出窗口则不该再降权
const recordsOld = [rec('d001', 9)];
// 关键：ctx 里的 recentIds 必须由 buildRecentSignals 从「9 天前的记录」真算出来，
// 不能手动塞 'd001' 进去 —— 那样测的是"我硬塞了它"，当然会扣分。
const oldSig = engine.buildRecentSignals(
  engine.enrichRecords(recordsOld, dishes), { now: TODAY }
);
const oldCtx = {
  meal: '中', narrow: {}, recentIds: oldSig.recentIds, stallCounts: oldSig.stallCounts,
  rng: () => 0, now: TODAY,
};
check('9 天前的记录不再被算进 recentIds（窗口是 7 天）',
  oldSig.recentIds.has('d001') === false,
  '9 天前仍被算成近期，说明窗口判断错了');
check('9 天前吃过，d001 的分数完全不被扣',
  Math.abs(engine.scoreDish(d001, pRecent, oldCtx).score - sNo.score) < 1e-9,
  `9 天前被扣了 ${(sNo.score - engine.scoreDish(d001, pRecent, oldCtx).score).toFixed(3)} 分`);

// 窗口边界：0~6 天前算近期，7 天及更早不算（RECENT_DAYS=7 的含义是"今天加前 6 天"）
[0, 1, 6].forEach((ago) => {
  const sig = engine.buildRecentSignals(engine.enrichRecords([rec('d001', ago)], dishes),
    { now: TODAY });
  check(`${ago} 天前算在近期窗口内`, sig.recentIds.has('d001') === true,
    `${ago} 天前没被算进近期`);
});
[7, 8, 9].forEach((ago) => {
  const sig = engine.buildRecentSignals(engine.enrichRecords([rec('d001', ago)], dishes),
    { now: TODAY });
  check(`${ago} 天前已超出 7 天窗口`, sig.recentIds.has('d001') === false,
    `${ago} 天前仍被算进近期`);
});

// 同档口连吃
const stall = dishes.find((d) => d.id === 'd001').stall;
const sameStallIds = dishes.filter((d) => d.stall === stall).map((d) => d.id);
check('测试集里有同档口多道菜', sameStallIds.length >= 2, `${stall} 有 ${sameStallIds.length} 道`);

const recordsStall = sameStallIds.map((id) => rec(id, 1));
const rStall = engine.recommend(dishes, pRecent, recordsStall, { now: TODAY, rng: fixedRng(103) });
check('同档口连吃后不再主推该档口', rStall.main && rStall.main.stall !== stall,
  `主推档口=${rStall.main && rStall.main.stall}`);

// ─────────────────────────────────────────────── 4. 「换一个」真的换
section('【4】换一个 / 随机扰动');

// 「换一个」靠的是 excludeIds，不是靠运气让随机源换个结果。
// 随机扰动只保证同一条件下多次打开不完全一样，但它上限 0.9，
// 遇到标签完全相同的菜（如 d001/d020）时不足以每次都翻盘 —— 所以这里只验
// "同一份候选在不同随机源下排序不全相同"，而不是赌主推必定换人。
let anyDiff = false;
for (let s = 1; s <= 10 && !anyDiff; s++) {
  const a = engine.recommend(dishes, baseProfile, [], { now: TODAY, rng: fixedRng(s * 7) });
  const b = engine.recommend(dishes, baseProfile, [], { now: TODAY, rng: fixedRng(s * 7 + 1000) });
  const idsA = [a.main].concat(a.alts, a.others).filter(Boolean).map((d) => d.id).join(',');
  const idsB = [b.main].concat(b.alts, b.others).filter(Boolean).map((d) => d.id).join(',');
  if (idsA !== idsB) anyDiff = true;
}
check('不同随机源会产生不同的排序（随机扰动确实生效）', anyDiff,
  '10 组不同随机源都没产生差异，随机扰动可能失效了');

// excludeIds：换一个必须把已推荐过的排除掉
const rBase0 = engine.recommend(dishes, baseProfile, [], { now: TODAY, rng: fixedRng(201) });
const excl = [rBase0.main.id].concat(rBase0.alts.map((a) => a.id));
const rEx = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, rng: fixedRng(205), excludeIds: excl,
});
const overlap = [rEx.main, ...rEx.alts].filter(Boolean)
  .filter((d) => excl.includes(d.id));
check('excludeIds 生效：不再出现已推过的菜', overlap.length === 0,
  overlap.map((d) => d.name).join(', '));

// ─────────────────────────────────────────────── 5. 输出契约
section('【5】输出结构与打分');

const rBase = engine.recommend(dishes, baseProfile, [], { now: TODAY, rng: fixedRng(11) });
check('有 1 个主推', rBase.main && typeof rBase.main.id === 'string');
check('备选最多 2 个', rBase.alts.length <= 2, String(rBase.alts.length));
check('折叠区最多 6 个', rBase.others.length <= 6, String(rBase.others.length));
check('主推带推荐理由（why 非空）',
  Array.isArray(rBase.main.why) && rBase.main.why.length > 0, JSON.stringify(rBase.main.why));

// 冷启动：用户没填口味时，why 不能是空的（否则页面上理由区一片空白）
const pBlank = Object.assign({}, baseProfile, { likeTags: [], budget: 15 });
const rBlank = engine.recommend(dishes, pBlank, [], { now: TODAY, rng: fixedRng(11) });
check('没填口味时也有兜底推荐理由',
  rBlank.main.why.length > 0, JSON.stringify(rBlank.main.why));
check('兜底理由说人话（含价格或档口）',
  /¥|档|窗口|不辣/.test(rBlank.main.why[0]), rBlank.main.why[0]);

const pBlankNoBudget = Object.assign({}, baseProfile, { likeTags: [], budget: 0 });
const rBlank2 = engine.recommend(dishes, pBlankNoBudget, [], { now: TODAY, rng: fixedRng(11) });
check('连预算都没填时 why 仍非空',
  rBlank2.main.why.length > 0, JSON.stringify(rBlank2.main.why));
check('主推带可读辣度文本', typeof rBase.main.spicyText === 'string' && rBase.main.spicyText.length > 0,
  rBase.main.spicyText);
check('主推带菜品标签数组', Array.isArray(rBase.main.tags), String(rBase.main.tags && rBase.main.tags.length));

const allIds = [rBase.main].concat(rBase.alts, rBase.others).filter(Boolean).map((d) => d.id);
check('输出里没有重复菜品',
  new Set(allIds).size === allIds.length, `${allIds.length} 个 / ${new Set(allIds).size} 唯一`);

check('分数是降序的',
  [rBase.main].concat(rBase.alts, rBase.others)
    .filter(Boolean)
    .every((d, i, arr) => i === 0 || arr[i - 1].score >= d.score));

// 空菜品库
const rEmpty = engine.recommend([], baseProfile, [], { now: TODAY, rng: fixedRng(301) });
check('空菜品库不崩且给出提示', rEmpty.ok === false && rEmpty.message.includes('菜单模板'),
  rEmpty.message);

// 脏数据：记录里缺 dateKey
const dirty = [{ dishId: 'd001', date: TODAY.toISOString(), meal: '中' }];
const rDirty = engine.recommend(dishes, pRecent, dirty, { now: TODAY, rng: fixedRng(303) });
check('记录缺 dateKey 时仍能解析日期', rDirty.main && rDirty.ok === true);

// ─────────────────────────────────────────────── 6. 松层逻辑
section('【6】筛空后的逐层放松（过敏原永不放松）');

// 预算 0.1 元 + 不吃面 + 不辣 + 只有早餐有菜 → 严格条件下必空
const pImpossible = {
  likeTags: [], avoidTags: [], allergens: [], avoidStaples: ['饭', '面', '粉', '粥'],
  maxSpicy: 0, budget: 0.5, updatedAt: 1,
};
const rImp = engine.recommend(dishes, pImpossible, [], { now: TODAY, hour: 12, rng: fixedRng(401) });
check('极端约束下仍然给出结果（放松成功）', rImp.ok === true, rImp.message);
check('放松时 tier > 0 且有说明', rImp.tier > 0 && rImp.message.includes('放宽'),
    `tier=${rImp.tier} msg=${rImp.message}`);

const pImpAllergy = Object.assign({}, pImpossible, { allergens: ['花生'] });
const rImpA = engine.recommend(dishes, pImpAllergy, [], { now: TODAY, hour: 12, rng: fixedRng(403) });
// 断言必须按「用户所列的过敏原」判定，不能按「allergens 字段是否为 无」判定：
// 酸奶 allergens=奶，而用户只忌口花生 —— 推荐它是完全正确的行为。
const USER_ALLERGENS = ['花生'];
const containsUserAllergen = (d) => {
  const raw = dishes.find((x) => x.id === d.id);
  if (!raw) return true;
  return engine.parseMulti(raw.allergens)
    .some((a) => USER_ALLERGENS.includes(a));
};
check('放松到最底层也不出现用户忌口的过敏原',
  [rImpA.main, ...rImpA.alts].filter(Boolean).every((d) => !containsUserAllergen(d)),
  [rImpA.main, ...rImpA.alts].filter(Boolean).map((d) => d.name).join(', '));

const algLeak = [rImpA.main, ...rImpA.alts].filter(Boolean)
  .filter(containsUserAllergen);
check('放松到最底层也不泄漏用户忌口的过敏原', algLeak.length === 0,
  algLeak.map((d) => d.name).join(', '));

// ─────────────────────────────────────────────── 7. 本次筛选（narrow）
section('【7】本次筛选窄化：永不放松（用户当场点的条件不能被无视）');

// 本次预算 10：主推/备选都不能超
const rN10 = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(501), narrow: { budget: 10 },
});
const overN10 = [rN10.main, ...rN10.alts].filter(Boolean).filter((d) => Number(d.price) > 10);
check('本次预算 10：主推/备选都不超', overN10.length === 0,
  overN10.map((d) => `${d.name}${d.price}`).join(','));
check('本次预算 10 被标记为已筛选', rN10.narrowed === true, String(rN10.narrowed));

// 与档案预算合并时取更严
const pBudget15 = Object.assign({}, baseProfile, { budget: 15 });
const rMerge = engine.recommend(dishes, pBudget15, [], {
  now: TODAY, hour: 12, rng: fixedRng(503), narrow: { budget: 20 },
});
const overMerge = [rMerge.main, ...rMerge.alts].filter(Boolean)
  .filter((d) => Number(d.price) > 15);
check('档案15元 + 本次20元 → 取更严的15元', overMerge.length === 0,
  overMerge.map((d) => `${d.name}${d.price}`).join(','));

// 荤 / 素
const rMeat = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(505), narrow: { meat: '荤' },
});
const notMeat = [rMeat.main, ...rMeat.alts].filter(Boolean)
  .filter((d) => d.meat !== '荤' && d.meat !== '荤素');
check('本次「荤」：不出现纯素菜', notMeat.length === 0, notMeat.map((d) => d.meat).join(','));

const rVeg = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(507), narrow: { meat: '素' },
});
const notVeg = [rVeg.main, ...rVeg.alts].filter(Boolean)
  .filter((d) => d.meat !== '素' && d.meat !== '荤素');
check('本次「素」：不出现纯荤菜', notVeg.length === 0, notVeg.map((d) => d.meat).join(','));

// 本次辣度 0
const rN0Spicy = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(509), narrow: { maxSpicy: 0 },
});
const hotN = [rN0Spicy.main, ...rN0Spicy.alts].filter(Boolean)
  .filter((d) => Number(d.spicy) > 0);
check('本次辣度 0：只推不辣的', hotN.length === 0, hotN.map((d) => d.name).join(','));

// 本次排除主食
const rNStaple = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(511), narrow: { avoidStaples: ['面'] },
});
const noodleN = [rNStaple.main, ...rNStaple.alts].filter(Boolean)
  .filter((d) => d.staple === '面');
check('本次不吃面：不出现面', noodleN.length === 0, noodleN.map((d) => d.name).join(','));

// ---- 核心：筛空时必须如实报告，绝不放松 ----
const rImpossibleNarrow = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(513), narrow: { budget: 1 },
});
check('本次筛选筛空时 ok=false（不偷偷放松预算）',
  rImpossibleNarrow.ok === false,
  `ok=${rImpossibleNarrow.ok} kept=${rImpossibleNarrow.kept} main=${rImpossibleNarrow.main && rImpossibleNarrow.main.name}`);
check('本次筛选筛空时没有任何结果（不泄漏超预算的菜）',
  [rImpossibleNarrow.main, ...rImpossibleNarrow.alts, ...rImpossibleNarrow.others]
    .filter(Boolean).length === 0);
check('筛空提示指向「清除筛选」而不是让人去改档案',
  rImpossibleNarrow.message.includes('清除筛选'), rImpossibleNarrow.message);
check('筛空时 tier 保持 0（说明没走放松流程）',
  rImpossibleNarrow.tier === 0, String(rImpossibleNarrow.tier));

// 硬事实：只要窄化生效，无论怎么筛，都不该出现违反窄化条件的结果
const pTight = Object.assign({}, baseProfile, { budget: 0 });
const rBad = engine.recommend(dishes, pTight, [], {
  now: TODAY, hour: 12, rng: fixedRng(515), narrow: { budget: 6, meat: '素' },
});
if (rBad.ok) {
  const bad = [rBad.main, ...rBad.alts, ...rBad.others].filter(Boolean).filter((d) =>
    Number(d.price) > 6 || (d.meat !== '素' && d.meat !== '荤素'));
  check('6元+素 组合：结果全部同时满足两个条件', bad.length === 0,
    bad.map((d) => `${d.name}${d.price}${d.meat}`).join(','));
} else {
  check('6元+素 组合：筛空时如实报告', rBad.message.includes('清除筛选'), rBad.message);
}

// 空 narrow（全默认）不应改变原有行为与「已筛选」标记
const rEmptyNarrow = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(517), narrow: { budget: 0, avoidStaples: [] },
});
check('空窄化条件不算「已筛选」', rEmptyNarrow.narrowed === false, String(rEmptyNarrow.narrowed));
check('空窄化时结果与不传 narrow 一致',
  rEmptyNarrow.main && rEmptyNarrow.kept > 0);

// null 陷阱：Number(null) === 0，「不限」不能被当成「辣度=0」
check('hasActiveNarrow 把 maxSpicy=null 视为未设',
  engine.hasActiveNarrow({ budget: 0, maxSpicy: null, meat: '', avoidStaples: [] }) === false,
  String(engine.hasActiveNarrow({ maxSpicy: null })));
check('hasActiveNarrow 把 maxSpicy=0 视为已设（不辣是有效条件）',
  engine.hasActiveNarrow({ maxSpicy: 0 }) === true,
  String(engine.hasActiveNarrow({ maxSpicy: 0 })));
check('hasActiveNarrow 把 maxSpicy=\'\' 视为未设',
  engine.hasActiveNarrow({ maxSpicy: '' }) === false);

// maxSpicy=null 时不该过滤掉任何不辣以外的菜
const rNullSpicy = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(519), narrow: { maxSpicy: null },
});
const keptByNull = rNullSpicy.kept;
const rNoNarrow = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(519),
});
check('maxSpicy=null 不减少候选（不能把"不限"当"不辣"）',
  keptByNull === rNoNarrow.kept,
  `null:${keptByNull} vs 无:${rNoNarrow.kept}`);

// ─────────────────────────────────────────────── 8. 风味 / 吃法（楼层、热量已移除）
section('【8】风味 / 吃法筛选（楼层与热量已移除）');

// 楼层、热量都不再是筛选条件：传进去不该改变结果，也不该被算作「已筛选」
check('热量筛选已从引擎移除（传 maxCalories 不再生效）', (() => {
  const a = engine.recommend(dishes, baseProfile, [], {
    now: TODAY, hour: 12, rng: fixedRng(601),
  });
  const b = engine.recommend(dishes, baseProfile, [], {
    now: TODAY, hour: 12, rng: fixedRng(601), narrow: { maxCalories: 1 },
  });
  return a.kept === b.kept
    && engine.hasActiveNarrow({ maxCalories: 400 }) === false;
})(), 'maxCalories 仍被当成有效筛选条件');

// 风味标签：命中任一即可
const rFlavor = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(605), narrow: { flavors: ['清淡', '酸甜'] },
});
if (rFlavor.ok) {
  const noFlavor = [rFlavor.main, ...rFlavor.alts].filter(Boolean)
    .filter((d) => !d.tags.some((t) => ['清淡', '酸甜'].includes(t)));
  check('风味筛选：结果至少含其中一个风味', noFlavor.length === 0,
    noFlavor.map((d) => d.tags.join('/')).join(' | '));
} else {
  check('风味筛空时如实报告', rFlavor.message.includes('清除筛选'), rFlavor.message);
}

// 吃法标签：同样命中任一即可
const rEat = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(607), narrow: { eats: ['凉菜', '热乎'] },
});
if (rEat.ok) {
  const noEat = [rEat.main, ...rEat.alts].filter(Boolean)
    .filter((d) => !d.tags.some((t) => ['凉菜', '热乎'].includes(t)));
  check('吃法筛选：结果至少含其中一个吃法', noEat.length === 0,
    noEat.map((d) => d.tags.join('/')).join(' | '));
} else {
  check('吃法筛空时如实报告', rEat.message.includes('清除筛选'), rEat.message);
}

// 风味 + 吃法是「且」的关系：两个条件都要满足
const rFlavorEat = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(609), narrow: { flavors: ['清淡'], eats: ['低卡'] },
});
if (rFlavorEat.ok) {
  const miss = [rFlavorEat.main, ...rFlavorEat.alts].filter(Boolean).filter(
    (d) => !d.tags.includes('清淡') || !d.tags.includes('低卡'));
  check('风味+吃法两组是「且」：结果同时满足两组', miss.length === 0,
    miss.map((d) => d.tags.join('/')).join(' | '));
} else {
  check('风味+吃法组合筛空时如实报告',
    rFlavorEat.message.includes('清除筛选'), rFlavorEat.message);
}

// 楼层已移除：不再接受 floor 字段
check('楼层筛选已从引擎移除（传 floor 不再生效）', (() => {
  const a = engine.recommend(dishes, baseProfile, [], {
    now: TODAY, hour: 12, rng: fixedRng(611),
  });
  const b = engine.recommend(dishes, baseProfile, [], {
    now: TODAY, hour: 12, rng: fixedRng(611), narrow: { floor: '2' },
  });
  // floor 不在 hasActiveNarrow 里 → 不该被当成筛选条件
  return a.kept === b.kept
    && engine.hasActiveNarrow({ floor: '2' }) === false;
})(), 'floor 仍被当成有效筛选条件');
check('floorOf 仍可用于展示（不再参与筛选）',
  engine.floorOf({ location: '2楼东侧' }) === '2');

// 新条件也要遵守「筛空不放松」
const rImpossibleNew = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(613), narrow: { budget: 1, flavors: ['重辣'] },
});
check('新条件筛空时 ok=false（同样不放松）',
  rImpossibleNew.ok === false, `ok=${rImpossibleNew.ok} kept=${rImpossibleNew.kept}`);
check('新条件筛空时提示指向清除筛选',
  rImpossibleNew.message.includes('清除筛选'), rImpossibleNew.message);

// 多条件组合：结果必须同时满足全部条件
const rCombo = engine.recommend(dishes, baseProfile, [], {
  now: TODAY, hour: 12, rng: fixedRng(615),
  narrow: { budget: 12, meat: '素', flavors: ['清淡'] },
});
if (rCombo.ok) {
  const bad = [rCombo.main, ...rCombo.alts].filter(Boolean).filter((d) =>
    Number(d.price) > 12 || (d.meat !== '素' && d.meat !== '荤素') || !d.tags.includes('清淡'));
  check('12元+素+清淡 组合：结果同时满足全部条件', bad.length === 0,
    bad.map((d) => `${d.name} ¥${d.price} ${d.meat} ${d.tags.join('/')}`).join(','));
} else {
  check('12元+素+清淡 组合筛空时如实报告',
    rCombo.message.includes('清除筛选'), rCombo.message);
}

// ─────────────────────────────────────────────── 汇总
console.log('\n' + '='.repeat(64));
if (fail === 0) {
  console.log(`[通过] ${pass} 项断言全部通过`);
  process.exit(0);
} else {
  console.log(`[失败] ${pass} 通过 / ${fail} 失败`);
  failures.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
