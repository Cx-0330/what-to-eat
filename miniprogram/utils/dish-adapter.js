/**
 * 菜品适配层（防腐层）—— 把两种数据库文档统一成推荐引擎认识的形状
 *
 * 为什么必须有这一层：
 *   项目里有两条数据来源，字段命名故意不同：
 *
 *   1) 开发者录入的旧菜单（CSV 导入，16 字段）：
 *        id / name / stall / location / meal / price / spicy(0-3) / meat / staple / tags ...
 *   2) 用户共建的 UGC 菜品（docs/13 的新模型）：
 *        dish_name / shop_id / is_spicy('不辣'…'重辣') / is_meat('荤'/'素'/'不限')
 *        main_food('米饭'/'面'/'粉'/'粥'/'不限') / flavor_tags[] / eat_tags[] / image_urls[] / status
 *
 *   推荐引擎（utils/recommend.js）只认第一种。如果让引擎去兼容第二种，
 *   引擎里会到处出现「这个字段可能是中文枚举、也可能是数字」的分支，
 *   纯函数测试会变得难写，且每加一个来源就要改引擎。
 *
 *   所以转换只发生在这一层：**引擎永远只看到 16 字段模型**。
 *   UGC 文档的归属信息（status / shop_id / image_urls）以附加字段透传，
 *   供页面展示和审核用，不参与打分。
 *
 * 这一层是纯函数，可在 Node 里直接测（tools/test_ugc.js）。
 */

const ugc = require('./ugc');

/** 是否是用户共建的菜品文档（新模型） */
function isUgcDoc(d) {
  if (!d || typeof d !== 'object') return false;
  if (d.source === 'ugc') return true;
  return typeof d.dish_name === 'string' && typeof d.shop_id === 'string';
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** 旧菜单（CSV 导入）→ 引擎字段。缺字段的脏数据也要给安全默认值，不能返回 undefined */
function legacyToDish(d) {
  const src = d || {};
  return {
    id: src.id || src._id,
    name: src.name,
    stall: src.stall,
    location: src.location,
    meal: src.meal,
    price: src.price,
    spicy: src.spicy,
    meat: src.meat,
    staple: src.staple,
    tags: src.tags,
    allergens: src.allergens,
    calories: src.calories,
    available: src.available,
    weight: num(src.weight, 1),
    note: src.note || '',
    // 旧数据没有 status：视为「已通过」。迁移函数会把它们补成 approved，
    // 但在迁移之前也不能让整份菜单消失。
    status: src.status || ugc.STATUS.APPROVED,
    ugc: false,
    image: '',
    imageUrls: [],
    shopId: '',
  };
}

/** UGC 文档 → 引擎字段 + 页面要用的附加信息 */
function ugcToDish(d) {
  const src = d || {};
  const images = Array.isArray(src.image_urls) ? src.image_urls.filter(Boolean) : [];
  const flavor = Array.isArray(src.flavor_tags) ? src.flavor_tags : [];
  const eat = Array.isArray(src.eat_tags) ? src.eat_tags : [];
  const allergens = Array.isArray(src.allergens) ? src.allergens.filter(Boolean) : [];
  const level = ugc.SPICY_TO_LEVEL[src.is_spicy];

  return {
    id: src._id || src.id,
    name: src.dish_name,
    stall: src.shop_name || '',
    location: src.area || '校外',
    meal: Array.isArray(src.meal) ? src.meal.join('|') : (src.meal || ''),
    price: num(src.price, 0),
    spicy: level == null ? 0 : level,
    meat: ugc.MEAT_TO_ENGINE[src.is_meat] || '荤素',
    staple: ugc.MAIN_FOOD_TO_STAPLE[src.main_food] || '不限',
    tags: flavor.concat(eat),
    // UGC 表单里没填 = 不含；填了就是真实过敏原。引擎的忌口硬过滤靠它，
    // 这里绝不能反过来说「无」——没选过敏原本来就代表「不含/不清楚」，
    // 页面文案已明确要求「有就勾上」。
    allergens: allergens.length ? allergens.join('|') : '无',
    calories: 0,
    available: src.available || '是',
    weight: 1,
    note: src.note || '',
    status: src.status || ugc.STATUS.PENDING,
    ugc: true,
    image: images[0] || '',
    imageUrls: images,
    shopId: src.shop_id || '',
    ownerOpenid: src.owner_openid || '',
    createdAt: src.created_at || null,
  };
}

/** 统一入口：两种文档都吃 */
function normalize(d) {
  return isUgcDoc(d) ? ugcToDish(d) : legacyToDish(d);
}

/** 只放行「已通过」或「旧数据（没有 status）」—— 读取链和引擎共用这一条判定 */
function isVisible(dish) {
  if (!dish) return false;
  return !dish.status || dish.status === ugc.STATUS.APPROVED;
}

module.exports = {
  isUgcDoc,
  legacyToDish,
  ugcToDish,
  normalize,
  isVisible,
};
