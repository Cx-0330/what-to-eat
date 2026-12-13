/**
 * UGC 提交契约 —— 字段枚举 / 校验 / 载荷构建（纯函数，一行 wx 都不碰）
 *
 * 为什么单独一层：
 *   发布页（多步表单）、我的投稿、审核台、云函数校验都要用到同一套字段口径。
 *   如果页面各写一份「辣度怎么转、价格怎么判」，就会出现「前端能提交、后端判非法」
 *   或者「存的枚举和筛选项对不上」——这正是本项目最怕的口径分叉。
 *
 * 与后端的关系：
 *   云函数 cloudfunctions/ugc/lib/validate.js 有一份**同构**的校验（云函数目录不能
 *   直接 require 小程序代码）。两边的枚举由 tools/test_ugc.js 逐项比对，改一处忘
 *   另一处会直接测试红，不靠记忆。
 *
 * 与推荐引擎的关系（重要）：
 *   用户提交的表单字段（is_spicy / is_meat / main_food / flavor_tags / eat_tags）
 *   不是推荐引擎吃的字段。两者之间的转换只允许发生在 utils/dish-adapter.js，
 *   本文件只负责「表单 ↔ 数据库字段」，不碰引擎。
 *
 * 数据结构见 docs/13-UGC用户共建.md 第二节。
 */

const fo = require('./filter-options');

// ─────────────────────────────────────────────── 常量

const LIMITS = {
  shopNameMin: 2,
  shopNameMax: 24,
  addressMin: 2,
  addressMax: 60,
  dishNameMin: 2,
  dishNameMax: 24,
  noteMax: 60,
  priceMin: 1,
  priceMax: 999,
  maxImages: 3,
  maxTags: 4,
};

/** 距离片区：与推荐引擎的 location 三档完全一致，不能新增第四档 */
const AREAS = ['食堂', '堕落街', '校外'];

/** shops / dishes 共用的审核状态 */
const STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
};

const STATUS_TEXT = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已驳回',
};

const STATUS_HINT = {
  pending: '审核通过后才会出现在推荐里',
  approved: '已通过审核，可以出现在推荐结果中',
  rejected: '未通过审核，可按驳回原因修改后重新提交',
};

// —— dishes 表的字段枚举（docs/13）——
const SPICY_ENUM = ['不辣', '微辣', '中辣', '重辣'];
const MEAT_ENUM = ['荤', '素', '不限'];
const MAIN_FOOD_ENUM = ['米饭', '面', '粉', '粥', '不限'];
const MEAL_ENUM = ['早', '中', '晚'];
const ALLERGEN_ENUM = ['花生', '鸡蛋', '奶', '麸质', '大豆', '鱼', '虾', '坚果'];

// 风味 / 吃法直接复用筛选面板的单一真源：用户能勾的才允许提交，
// 保证「提交的标签」一定能在 pick 页 / 推荐页筛得到。
const FLAVOR_ENUM = fo.FLAVOR_OPTS.map((o) => o.value);
const EAT_ENUM = fo.EAT_OPTS.map((o) => o.value);

// —— 表单枚举 → 引擎字段（供 dish-adapter 使用）——
const SPICY_TO_LEVEL = { 不辣: 0, 微辣: 1, 中辣: 2, 重辣: 3 };
const MEAT_TO_ENGINE = { 荤: '荤', 素: '素', 不限: '荤素' };
const MAIN_FOOD_TO_STAPLE = { 米饭: '饭', 面: '面', 粉: '粉', 粥: '粥', 不限: '不限' };

// —— 表单视图（发布页直接渲染，label = value，避免两套说法）——
const SPICY_OPTS = SPICY_ENUM.map((v) => ({ value: v, label: v }));
const MEAT_OPTS = MEAT_ENUM.map((v) => ({ value: v, label: v === '不限' ? '不限（荤素都行）' : v }));
const MAIN_FOOD_OPTS = MAIN_FOOD_ENUM.map((v) => ({ value: v, label: v === '不限' ? '不限' : v }));
const MEAL_OPTS = MEAL_ENUM.map((v) => ({
  value: v,
  label: { 早: '早餐', 中: '午餐', 晚: '晚餐' }[v],
}));
const FLAVOR_OPTS = fo.FLAVOR_OPTS.map((o) => ({ value: o.value, label: o.label }));
const EAT_OPTS = fo.EAT_OPTS.map((o) => ({ value: o.value, label: o.label }));
const ALLERGEN_OPTS = ALLERGEN_ENUM.map((v) => ({ value: v, label: v }));
const AREA_OPTS = AREAS.map((v) => ({ value: v, label: v }));

// ─────────────────────────────────────────────── 小工具

function trim(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/** 按字符（而不是 UTF-16 码元）数长度：一个 emoji 不该算 2 个字 */
function charLen(v) {
  return Array.from(String(v == null ? '' : v)).length;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

/** 坐标专用：null / '' / undefined 都是「没选点」，不能当成 0 度（赤道） */
function coord(v) {
  if (v === null || v === undefined || v === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function oneOf(v, list) {
  return list.includes(v);
}

function uniqueIn(arr, list) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  arr.forEach((v) => {
    if (list.includes(v) && !out.includes(v)) out.push(v);
  });
  return out;
}

function fail(field, message) {
  return { ok: false, field, message };
}

function ok(value) {
  return { ok: true, value };
}

/** 统一把「第一条错误」取出来给页面弹 Toast 用 */
function firstError(result) {
  return (result && result.message) || '';
}

// ─────────────────────────────────────────────── 状态文案

function statusText(status) {
  return STATUS_TEXT[status] || '待审核';
}

function statusHint(status) {
  return STATUS_HINT[status] || STATUS_HINT.pending;
}

/** 是否还能「改一改重新提交」：被驳回才需要重提，待审核/已通过都不该重复投 */
function canResubmit(status) {
  return status === STATUS.REJECTED;
}

// ─────────────────────────────────────────────── 校验

/**
 * 校验店铺（第 1 步）。
 * location 必须是地图选点返回的经纬度：只存文字地址的话，后续「附近的美食」
 * 永远做不了，而且同一个地址不同人写法不同，会分裂成多家店。
 * @returns {{ok:true,value:object}|{ok:false,field:string,message:string}}
 */
function validateShop(input) {
  const s = input || {};
  const shopName = trim(s.shop_name);
  const len = charLen(shopName);
  if (len < LIMITS.shopNameMin || len > LIMITS.shopNameMax) {
    return fail('shop_name', `店铺名称需要 ${LIMITS.shopNameMin}–${LIMITS.shopNameMax} 个字`);
  }
  const address = trim(s.address);
  const addrLen = charLen(address);
  if (addrLen < LIMITS.addressMin || addrLen > LIMITS.addressMax) {
    return fail('address', `地址需要 ${LIMITS.addressMin}–${LIMITS.addressMax} 个字，可先用地图选点再补门牌`);
  }
  if (!oneOf(s.area, AREAS)) {
    return fail('area', '请选择店铺所在片区（食堂 / 堕落街 / 校外）');
  }
  const latitude = coord(s.latitude);
  const longitude = coord(s.longitude);
  if (!(latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180)) {
    return fail('location', '请点「选择店铺位置」，在地图上选一个点');
  }
  return ok({
    shop_name: shopName,
    address,
    area: s.area,
    latitude,
    longitude,
    location_name: trim(s.location_name).slice(0, 40),
  });
}

/**
 * 校验菜品（第 2 步）。
 * @param {object} input 表单值
 * @param {object} [opts] { imageCount } —— 发布页传本地图片数；
 *        云函数不传，改为校验 image_urls（cloud:// 开头）。
 */
function validateDish(input, opts) {
  const d = input || {};
  const o = opts || {};
  const name = trim(d.dish_name);
  const len = charLen(name);
  if (len < LIMITS.dishNameMin || len > LIMITS.dishNameMax) {
    return fail('dish_name', `菜品名称需要 ${LIMITS.dishNameMin}–${LIMITS.dishNameMax} 个字`);
  }
  const price = num(d.price);
  if (!(price >= LIMITS.priceMin && price <= LIMITS.priceMax)) {
    return fail('price', `价格需要是 ${LIMITS.priceMin}–${LIMITS.priceMax} 之间的数字`);
  }
  if (!oneOf(d.is_spicy, SPICY_ENUM)) {
    return fail('is_spicy', '请选择辣度');
  }
  if (!oneOf(d.is_meat, MEAT_ENUM)) {
    return fail('is_meat', '请选择荤素');
  }
  if (!oneOf(d.main_food, MAIN_FOOD_ENUM)) {
    return fail('main_food', '请选择主食类型');
  }
  const flavor = uniqueIn(d.flavor_tags, FLAVOR_ENUM);
  const eat = uniqueIn(d.eat_tags, EAT_ENUM);
  if (flavor.length > LIMITS.maxTags || eat.length > LIMITS.maxTags) {
    return fail('tags', `口味/吃法标签最多各选 ${LIMITS.maxTags} 个`);
  }
  const meal = uniqueIn(d.meal, MEAL_ENUM);
  const allergens = uniqueIn(d.allergens, ALLERGEN_ENUM);
  const note = trim(d.note);
  if (charLen(note) > LIMITS.noteMax) {
    return fail('note', `备注最多 ${LIMITS.noteMax} 个字`);
  }

  const imageCount = Number.isFinite(o.imageCount)
    ? o.imageCount
    : (Array.isArray(d.image_urls) ? d.image_urls.length : 0);
  if (imageCount < 1) {
    return fail('image_urls', '至少上传 1 张菜品照片');
  }
  if (imageCount > LIMITS.maxImages) {
    return fail('image_urls', `最多上传 ${LIMITS.maxImages} 张照片`);
  }

  return ok({
    dish_name: name,
    price: Math.round(price * 100) / 100,
    is_spicy: d.is_spicy,
    is_meat: d.is_meat,
    main_food: d.main_food,
    flavor_tags: flavor,
    eat_tags: eat,
    meal,
    allergens,
    note,
    image_urls: Array.isArray(d.image_urls)
      ? d.image_urls.filter((x) => typeof x === 'string').slice(0, LIMITS.maxImages)
      : [],
  });
}

// ─────────────────────────────────────────────── 载荷构建

/** 发布页 → 云函数 submitShop 的入参（只带服务器需要的东西） */
function buildShopPayload(form) {
  const f = form || {};
  return {
    shop_name: trim(f.shop_name),
    address: trim(f.address),
    area: f.area,
    latitude: coord(f.latitude),
    longitude: coord(f.longitude),
    location_name: trim(f.location_name),
  };
}

/** 发布页 → 云函数 submitDish 的入参（shop_name / area 由服务器按 shop_id 回填，客户端传了也不采信） */
function buildDishPayload(form, ctx) {
  const f = form || {};
  const c = ctx || {};
  return {
    shop_id: c.shopId || f.shop_id || '',
    dish_name: trim(f.dish_name),
    price: num(f.price),
    is_spicy: f.is_spicy,
    is_meat: f.is_meat,
    main_food: f.main_food,
    flavor_tags: Array.isArray(f.flavor_tags) ? f.flavor_tags.slice() : [],
    eat_tags: Array.isArray(f.eat_tags) ? f.eat_tags.slice() : [],
    meal: Array.isArray(f.meal) ? f.meal.slice() : [],
    allergens: Array.isArray(f.allergens) ? f.allergens.slice() : [],
    note: trim(f.note),
    image_urls: Array.isArray(f.image_urls) ? f.image_urls.slice() : [],
  };
}

/** 多选切换：返回新数组（不原地改，页面才好判断变化） */
function toggle(arr, value) {
  const list = Array.isArray(arr) ? arr.slice() : [];
  const i = list.indexOf(value);
  if (i >= 0) list.splice(i, 1);
  else list.push(value);
  return list;
}

/** 人话摘要：发布确认页 / 我的投稿都用它，避免两处拼串不一致 */
function dishSummary(dish) {
  const d = dish || {};
  const bits = [d.is_spicy, d.is_meat === '不限' ? '荤素不限' : d.is_meat];
  if (d.main_food && d.main_food !== '不限') bits.push(`主食${d.main_food}`);
  if (Array.isArray(d.meal) && d.meal.length && d.meal.length < 3) {
    bits.push(d.meal.map((m) => ({ 早: '早餐', 中: '午餐', 晚: '晚餐' }[m] || m)).join('/'));
  }
  return bits.filter(Boolean).join(' · ');
}

module.exports = {
  LIMITS,
  AREAS,
  STATUS,
  STATUS_TEXT,
  STATUS_HINT,
  SPICY_ENUM,
  MEAT_ENUM,
  MAIN_FOOD_ENUM,
  MEAL_ENUM,
  ALLERGEN_ENUM,
  FLAVOR_ENUM,
  EAT_ENUM,
  SPICY_TO_LEVEL,
  MEAT_TO_ENGINE,
  MAIN_FOOD_TO_STAPLE,
  SPICY_OPTS,
  MEAT_OPTS,
  MAIN_FOOD_OPTS,
  MEAL_OPTS,
  FLAVOR_OPTS,
  EAT_OPTS,
  ALLERGEN_OPTS,
  AREA_OPTS,
  charLen,
  uniqueIn,
  firstError,
  statusText,
  statusHint,
  canResubmit,
  validateShop,
  validateDish,
  buildShopPayload,
  buildDishPayload,
  toggle,
  dishSummary,
};
