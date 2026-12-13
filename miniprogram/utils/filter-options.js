/**
 * 筛选选项 —— 单一真源
 *
 * 为什么要有这个文件：
 *   第 7 模块新增了「先选标签再出结果」的 pick 页，而推荐页本来就有一套
 *   「本次筛选」面板。两边用的是完全相同的条件组（餐段/距离/预算/辣度/荤素/
 *   主食/风味/吃法）。如果各写一份词表，改一处忘另一处，pick 页选了「管饱」、
 *   推荐页却按「饱腹」去匹配，用户会看到「我明明选了却没生效」——这正是
 *   项目里反复踩过的口径分叉坑。
 *
 *   所以这里集中定义：
 *     - 8 组选项常量（值、文案）
 *     - narrow 的默认值 / 序列化 / 反序列化（pick → recommend 走 URL 传参）
 *     - 两种视图构建：推荐页要的 3 个单选组、pick 页要的 8 组统一标签
 *     - 条件摘要（人话）
 *
 *   本文件是纯函数，一行 wx 都不碰，可在 Node 里直接测。
 *
 * narrow 结构（与推荐引擎 recommend.js 的 narrow 完全一致）：
 *   budget        number  0 = 不限
 *   maxSpicy      number|null  0..3，null = 不限
 *   meat          string  '' | '荤' | '素'
 *   meals         string[]  餐段多选（'早'|'中'|'晚'），[] = 不按餐段筛（全时段）
 *   locations     string[]  距离多选（'食堂'|'堕落街'|'校外'），[] = 不限距离
 *   avoidStaples  string[]
 *   flavors       string[]
 *   eats          string[]
 */

// ─── 选项常量 ───────────────────────────────────────────────
// single 组用 raw 表示真实值；「不限」的辣度/荤素用空串 ''，
// 这是为了绕开 dataset 把 null 变成字符串 'null' 的老坑（见 recommend.js 注释）。

// 餐段：回答「这是哪一顿」。2026-11-13 起**不再按钟点硬过滤**——任何时段都能
// 选到所有在售菜品，餐段变成用户可勾的多选 tag。默认勾「中|晚」（学生白天吃饭
// 的主场景），勾「早」才会把米线/煎饼果子/牛肉面这类早餐档拉进来；全不勾 = 全时段。
const MEAL_OPTS = [
  { value: '早', label: '早餐' },
  { value: '中', label: '午餐' },
  { value: '晚', label: '晚餐' },
];

/** 默认餐段：中午 + 晚上都勾（2026-11-13 本人指定）。返回新数组，避免共享引用被改脏 */
function defaultMeals() {
  return ['中', '晚'];
}

// 预算档位：从 8 元到 100 元。
// 为什么是这几档（2026-11-13 本人要求「多设几个更高的档位」）：
// 菜单价格带已经从「8–20 元」扩到「6 元的蛋挞 → 69/100 元的自助和烧烤」，只有
// 20 元封顶时，贵的菜根本点不到档位。100 是烧烤单次消费的实价档。
// 档位之间留 5/10/20 元的间隔，避免选项太多把面板撑成两行还选不准。
const BUDGET_OPTS = [
  { key: 'b0', label: '不限', raw: 0 },
  { key: 'b8', label: '8元', raw: 8 },
  { key: 'b10', label: '10元', raw: 10 },
  { key: 'b15', label: '15元', raw: 15 },
  { key: 'b20', label: '20元', raw: 20 },
  { key: 'b25', label: '25元', raw: 25 },
  { key: 'b30', label: '30元', raw: 30 },
  { key: 'b40', label: '40元', raw: 40 },
  { key: 'b70', label: '70元', raw: 70 },
  { key: 'b100', label: '100元', raw: 100 },
];

// 辣度是「上限」语义：0不辣 / 1微辣 / 2中辣 / 3重辣。
// 3 与菜单数据模型、推荐引擎、口味问卷第 4 题「多辣都行」一致（见 store.js
// VOCAB.maxSpicyRange、recommend.js 的 maxSpicy 硬过滤、check_menu.py 0/1/2/3）。
// 注意「不限」是 null（完全不参与取 min），「重辣」是上限 3（仍参与、但不排任何菜），
// 两者语义不同，不是重复项。
const SPICY_OPTS = [
  { key: 's-1', label: '不限', raw: '' },
  { key: 's0', label: '不辣', raw: 0 },
  { key: 's1', label: '微辣', raw: 1 },
  { key: 's2', label: '中辣', raw: 2 },
  { key: 's3', label: '重辣', raw: 3 },
];

// 距离：回答「人现在在哪」。菜单按 location 分了三档（食堂/堕落街/校外），
// 与学生实际动线强相关（在食堂门口就只想看食堂的、想聚餐就只想去校外）。
// 与「楼层」不同：楼层和食物风味无关，距离档却直接决定"走不走得动"。
// 默认全不勾 = 不限距离（三档都推）。
const LOCATION_OPTS = [
  { value: '食堂', label: '食堂' },
  { value: '堕落街', label: '堕落街' },
  { value: '校外', label: '校外' },
];

const MEAT_OPTS = [
  { key: 'm-all', label: '不限', raw: '' },
  { key: 'm-hun', label: '荤', raw: '荤' },
  { key: 'm-su', label: '素', raw: '素' },
];

// 主食：value 是数据库值，label 是给人看的说法。
// 「都可以」是万能牌（2026-11-14 本人要求新增）：勾它 = 本组不排除任何主食，
// 且勾选态独立成立（不吃黑名单清空）。防止用户面对 4 个否定式 tag 不知道
// "全不勾就是都能吃" —— 给一个明确的肯定选项。
const STAPLE_ALL = '都可以吃';
const STAPLE_OPTS = [
  { value: STAPLE_ALL, label: '都可以吃' },
  { value: '饭', label: '不吃米饭' },
  { value: '面', label: '不吃面' },
  { value: '粉', label: '不吃粉' },
  { value: '粥', label: '不喝粥' },
];

// 风味：回答「想吃什么味道」。
// 口径（2026-11-13 本人要求）：**只列当前真实菜单里出现过的标签**。菜单里一道都没有的
// 选项（比如菜单全不辣时的「清淡」「重辣」）留在面板上只会让人选了永远 0 命中，
// 看起来像推荐坏了 —— 所以有菜了再加回来，改这一处即可，pick 页与推荐页会同步。
// 为什么不从菜品库动态生成：pick 页在出结果前不加载菜品库，静态词表才能保证
// 点开就有选项，也不会因为云端读不到/缓存过期而变成空面板。
const FLAVOR_OPTS = [
  { value: '重口', label: '重口' },
  { value: '家常', label: '家常' },
  { value: '下饭', label: '下饭' },
  { value: '汤面', label: '汤面' },
];

// 吃法：回答「想怎么吃」。label 与 value 不同（「饱腹」→「管饱」）时，
// 摘要要沿用面板说法，见 buildSummary。同样只保留当前菜单里真实出现的标签
// （凉菜/低卡/减脂 目前一道菜都没有，已按要求移除；有菜了再加回来）。
// 2026-11-13 本人要求新增：小吃 / 甜点 / 奶茶 / 烤肉
// （小吃=炸鸡腿/煎饼果子/薯条，甜点=蛋挞/抹茶麻薯，奶茶=抹茶麻薯，
//   烤肉=阿亲家/流浪饱饱两家自助、耗王烧烤）。
const EAT_OPTS = [
  { value: '热乎', label: '热乎' },
  { value: '饱腹', label: '管饱' },
  { value: '解馋', label: '解馋' },
  { value: '早餐', label: '早餐' },
  { value: '小吃', label: '小吃' },
  { value: '甜点', label: '甜点' },
  { value: '奶茶', label: '奶茶' },
  { value: '烤肉', label: '烤肉' },
];

// 8 组的元信息（pick 页统一渲染用；顺序即展示顺序）。
// meals 放最前面：这是"这顿是哪一餐"，比预算/辣度更根本；
// locations 放最后：距离是"人在哪"的收尾限定（三片区都在步行范围，
// 先决定吃什么、最后在意距离再限定），放最后也不破坏既有 7 组的 step 语义。
const GROUPS = [
  { key: 'meals', title: '哪一餐', type: 'multi', field: 'meals', opts: MEAL_OPTS },
  { key: 'budget', title: '预算', type: 'single', field: 'budget', opts: BUDGET_OPTS },
  { key: 'maxSpicy', title: '辣度', type: 'single', field: 'maxSpicy', opts: SPICY_OPTS },
  { key: 'meat', title: '荤素', type: 'single', field: 'meat', opts: MEAT_OPTS },
  { key: 'avoidStaples', title: '不想吃的主食', type: 'multi', field: 'avoidStaples', opts: STAPLE_OPTS },
  { key: 'flavors', title: '想吃什么味道', type: 'multi', field: 'flavors', opts: FLAVOR_OPTS },
  { key: 'eats', title: '想怎么吃', type: 'multi', field: 'eats', opts: EAT_OPTS },
  { key: 'locations', title: '在哪个片区', type: 'multi', field: 'locations', opts: LOCATION_OPTS },
];

// ─── narrow 默认值 / 序列化 ─────────────────────────────────

/** 返回一份全新的默认 narrow（用函数而非常量，避免多处共享同一引用被改脏）。
 * meals 默认勾「中|晚」（2026-11-13 本人指定），想看早餐菜/深夜菜自行增勾，
 * 全不勾 = 全时段可选（不按餐段过滤）。 */
function defaultNarrow() {
  return {
    budget: 0,
    maxSpicy: null,
    meat: '',
    meals: defaultMeals(),
    locations: [],
    avoidStaples: [],
    flavors: [],
    eats: [],
  };
}

/** 把任意来源的 narrow 归一化：补齐缺字段、丢掉类型不对的值 */
function normalizeNarrow(raw) {
  const d = defaultNarrow();
  if (!raw || typeof raw !== 'object') return d;
  const b = Number(raw.budget);
  d.budget = Number.isFinite(b) && b >= 0 ? b : 0;
  // maxSpicy：null / undefined / '' 都表示「不限」，其余必须是 0..3 的数字
  if (raw.maxSpicy === null || raw.maxSpicy === undefined || raw.maxSpicy === '') {
    d.maxSpicy = null;
  } else {
    const s = Number(raw.maxSpicy);
    d.maxSpicy = Number.isFinite(s) && s >= 0 && s <= 3 ? s : null;
  }
  d.meat = ['荤', '素'].includes(raw.meat) ? raw.meat : '';
  // meals：餐段多选。旧数据没有这个字段时补默认「中|晚」；全不勾（[]）= 全时段合法。
  const mealArr = Array.isArray(raw.meals)
    ? raw.meals.filter((m) => MEAL_OPTS.some((o) => o.value === m))
    : null;
  d.meals = mealArr || defaultMeals();
  const arr = (v, allowed) => (Array.isArray(v)
    ? v.filter((x) => allowed.includes(x)) : []);
  d.locations = arr(raw.locations, LOCATION_OPTS.map((o) => o.value));
  // 主食黑名单：「都可以吃」是排他万能牌。applyMulti 已按「刚点的赢」处理，
  // 这里只兜底防脏数据（万一外部直塞矛盾组合，以万能牌为准）。
  let staples = arr(raw.avoidStaples, STAPLE_OPTS.map((o) => o.value));
  if (staples.includes(STAPLE_ALL)) staples = [STAPLE_ALL];
  d.avoidStaples = staples;
  d.flavors = arr(raw.flavors, FLAVOR_OPTS.map((o) => o.value));
  d.eats = arr(raw.eats, EAT_OPTS.map((o) => o.value));
  return d;
}

/**
 * 「这个单选组是不是被明确选过」。
 * 用户点「不限」时 narrow 里的值（budget=0 / maxSpicy=null / meat=''）与
 * 「从未点过」完全一致 —— 这正是 pick 页计数 bug 的根因。判断规则：
 *   budget    0 = 没设（默认就是不限，无法区分，只能靠 pick 页的显式记录）
 *   maxSpicy  非空 = 选过具体辣度
 *   meat      非空 = 选过荤/素
 * 「不限」本身永远返回 false —— 它必须由 pick 页的 explicitSingles 显式记录。
 */
function singleFieldSet(narrow, field) {
  const n = normalizeNarrow(narrow);
  if (field === 'budget') return n.budget > 0;
  if (field === 'maxSpicy') return n.maxSpicy !== null;
  if (field === 'meat') return n.meat !== '';
  return false;
}

/** pick → recommend：序列化成 URL query 值。
 * explicitSingles：pick 页里被用户明确点过的单选组（含「不限」）。
 * 有显式选择时附一个 ?all=1 参数，推荐页据此把「明确选的不限」与「没选」区分开。 */
function serialize(narrow, explicitSingles) {
  const body = JSON.stringify(normalizeNarrow(narrow));
  const marked = Array.isArray(explicitSingles) && explicitSingles.length > 0;
  return encodeURIComponent(marked ? body + '|all=1' : body);
}

/** recommend onLoad：从 URL query 还原，坏数据自动归一化、不会抛异常。
 * pick 页带显式选择时 URL body 末尾有 '|all=1' 标记，这里剥掉它，
 * 剩余部分照旧按 narrow 解析（标记本身由页面读 URL 的 all 参数消费）。 */
function deserialize(str) {
  if (!str) return defaultNarrow();
  try {
    let body = decodeURIComponent(str);
    if (body.endsWith('|all=1')) body = body.slice(0, -6);
    return normalizeNarrow(JSON.parse(body));
  } catch (e) {
    console.warn('[filter-options] narrow 参数解析失败，按未筛选处理', e);
    return defaultNarrow();
  }
}

/** URL 里是否带了「这组条件是用户明确选出来的」标记（pick 页 onGoRecommend 附上） */
function hasExplicitMark(rawAllParam) {
  return rawAllParam === '1' || rawAllParam === 1;
}

// ─── 视图构建 ───────────────────────────────────────────────

/**
 * 推荐页「本次筛选」面板要的 3 个单选组视图。
 * 结构保持与旧实现完全一致（含 key / raw / picked），这样推荐页的
 * onPickFilter 和既有测试都不用改。
 */
function buildRadioGroups(narrow) {
  const cur = normalizeNarrow(narrow);
  const budget = cur.budget;
  const spicy = cur.maxSpicy;

  const pickBudget = {};
  pickBudget[`b${budget}`] = true;
  const pickSpicy = {};
  pickSpicy[spicy === null ? 's-1' : `s${spicy}`] = true;
  const pickMeat = {};
  pickMeat[cur.meat === '' ? 'm-all' : (cur.meat === '荤' ? 'm-hun' : 'm-su')] = true;

  return [
    { key: 'budget', title: '预算', opts: BUDGET_OPTS, picked: pickBudget },
    { key: 'maxSpicy', title: '辣度', opts: SPICY_OPTS, picked: pickSpicy },
    { key: 'meat', title: '荤素', opts: MEAT_OPTS, picked: pickMeat },
  ];
}

/**
 * pick 页要的 8 组统一标签视图：每组 { key, title, type, opts:[{value,label,picked}] }。
 * single 组的 value 用字符串（避开 dataset 的 null 陷阱），onPickSingle 再转回真实类型。
 */
function buildAllGroups(narrow) {
  const cur = normalizeNarrow(narrow);

  const singleCurrent = {
    budget: String(cur.budget),
    maxSpicy: cur.maxSpicy === null ? '' : String(cur.maxSpicy),
    meat: cur.meat,
  };

  return GROUPS.map((g) => {
    let opts;
    if (g.type === 'single') {
      // BUDGET/SPICY/MEAT 的项是 {key,label,raw}
      opts = g.opts.map((o) => ({
        value: String(o.raw),
        label: o.label,
        picked: singleCurrent[g.field] === String(o.raw),
      }));
    } else {
      const chosen = cur[g.field] || [];
      // STAPLE/FLAVOR/EAT 的项是 {value,label}
      opts = g.opts.map((o) => ({
        value: o.value,
        label: o.label,
        picked: chosen.includes(o.value),
      }));
    }
    return { key: g.key, title: g.title, type: g.type, opts };
  });
}

/** 单选：把面板的 value 转成 narrow 的真实类型，返回新的 narrow */
function applySingle(narrow, field, value) {
  const n = normalizeNarrow(narrow);
  if (field === 'budget') n.budget = Number(value);
  else if (field === 'maxSpicy') n.maxSpicy = (value === '' || value == null) ? null : Number(value);
  else if (field === 'meat') n.meat = String(value);
  return n;
}

/** 多选：切换某一项，返回新的 narrow（meals 与其他多选同语义：全不勾 = 不筛）。
 * 主食组的「都可以吃」是排他万能牌，**谁刚被点谁赢**：
 *   点万能牌 → 清掉所有「不吃 xx」，只留它；
 *   点任何「不吃 xx」→ 万能牌自动退出（它可以正常勾上）。
 * 排他必须在这里做（此处才知道"刚点的是谁"），normalizeNarrow 只兜底防脏数据。 */
function applyMulti(narrow, field, value) {
  const n = normalizeNarrow(narrow);
  if (!['avoidStaples', 'flavors', 'eats', 'meals', 'locations'].includes(field)) return n;
  const list = n[field].slice();
  const i = list.indexOf(value);
  const turningOn = i < 0;
  if (i >= 0) list.splice(i, 1);
  else list.push(value);

  if (field === 'avoidStaples' && turningOn && value === STAPLE_ALL) {
    n.avoidStaples = [STAPLE_ALL];       // 万能牌赢：清空否定项
    return n;
  }
  if (field === 'avoidStaples' && turningOn) {
    n.avoidStaples = list.filter((s) => s !== STAPLE_ALL);   // 否定项赢：万能牌退出
    return n;
  }
  n[field] = list;
  return n;
}

/** 是否有生效中的条件（pick 页 hasAny / 推荐页 narrowed 共用）。
 * 餐段：与「默认勾 中|晚」不同（多勾了早餐、少勾任何一个、或全不勾走全时段）才算筛过。 */
function isNarrowed(narrow) {
  const n = normalizeNarrow(narrow);
  const dm = defaultMeals();
  const mealsTouched = n.meals.length !== dm.length
    || !dm.every((m) => n.meals.includes(m));
  return n.budget > 0
    || n.maxSpicy !== null
    || n.meat !== ''
    || mealsTouched
    || n.locations.length > 0
    || n.avoidStaples.length > 0
    || n.flavors.length > 0
    || n.eats.length > 0;
}

/** 统计已选了几项（pick 页顶部「已选 N 项」用）。按「项」不按「组」计数：
 * 多选组（哪一餐/距离/主食/风味/吃法）勾几个算几项 —— 默认勾着「午餐+晚餐」也是
 * 真实生效的勾选，必须计入，否则用户看到 tag 有 ✓ 而计数 0（2026-11-14 报障）。
 * explicitSingles：被用户明确点过的单选组（含「不限」），点过就算 1 项。 */
function countPicked(narrow, explicitSingles) {
  const n = normalizeNarrow(narrow);
  const exp = Array.isArray(explicitSingles) ? explicitSingles : [];
  let c = n.meals.length;                       // 哪一餐：勾几个算几个（默认 2）
  c += n.locations.length;                      // 距离：勾几个算几个
  if (n.budget > 0 || exp.includes('budget')) c++;
  if (n.maxSpicy !== null || exp.includes('maxSpicy')) c++;
  if (n.meat !== '' || exp.includes('meat')) c++;
  c += n.avoidStaples.length + n.flavors.length + n.eats.length;
  return c;
}

/** 餐段值 → 人话（'早'→'早餐'）。本文件是纯函数不能 require recommend.js（会循环依赖），
 * 这里放一份映射；recommend.js 里的 mealLabel 是同一张表，改一处记得另一处。 */
const MEAL_LABELS = { 早: '早餐', 中: '午餐', 晚: '晚餐' };

/** 把条件拼成一句人话（与推荐页旧的 buildSummary 输出保持一致）。
 * 餐段与默认不同（或全不勾）时显示勾选情况；与默认一致则不占摘要位（避免
 * 每次都显示「午餐/晚餐」把真正的筛选条件顶没）。 */
function buildSummary(narrow, explicitSingles) {
  const n = normalizeNarrow(narrow);
  const exp = Array.isArray(explicitSingles) ? explicitSingles : [];
  const dm = defaultMeals();
  const mealsTouched = n.meals.length !== dm.length || !dm.every((m) => n.meals.includes(m));
  const bits = [];
  if (n.meals.length === 0) bits.push('全时段');
  else if (mealsTouched) bits.push(n.meals.map((m) => MEAL_LABELS[m] || m).join('/'));
  n.locations.forEach((loc) => bits.push(loc));
  if (n.budget > 0) bits.push(`¥${n.budget}以内`);
  else if (exp.includes('budget')) bits.push('预算不限');
  if (n.maxSpicy !== null) {
    bits.push({ 0: '不辣', 1: '微辣', 2: '中辣', 3: '重辣' }[n.maxSpicy] || '限辣度');
  } else if (exp.includes('maxSpicy')) bits.push('辣度不限');
  if (n.meat) bits.push(n.meat);
  else if (exp.includes('meat')) bits.push('荤素不限');
  n.flavors.forEach((t) => bits.push(t));
  n.eats.forEach((t) => {
    const opt = EAT_OPTS.find((o) => o.value === t);
    bits.push(opt ? opt.label : t);   // 「饱腹」在面板上是「管饱」
  });
  if (n.avoidStaples.includes(STAPLE_ALL)) {
    bits.push('主食都可以吃');        // 万能牌单独成句，不跟「不吃 xx」混排
  } else {
    n.avoidStaples.forEach((st) => {
      bits.push(`不吃${{ 饭: '米饭', 面: '面', 粉: '粉', 粥: '粥' }[st] || st}`);
    });
  }
  return bits.join(' · ');
}

module.exports = {
  BUDGET_OPTS,
  SPICY_OPTS,
  MEAT_OPTS,
  LOCATION_OPTS,
  STAPLE_OPTS,
  STAPLE_ALL,
  FLAVOR_OPTS,
  EAT_OPTS,
  MEAL_OPTS,
  GROUPS,
  defaultMeals,
  defaultNarrow,
  normalizeNarrow,
  singleFieldSet,
  serialize,
  deserialize,
  hasExplicitMark,
  buildRadioGroups,
  buildAllGroups,
  applySingle,
  applyMulti,
  isNarrowed,
  countPicked,
  buildSummary,
};
