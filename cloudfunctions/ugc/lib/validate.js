/**
 * 服务端校验（云函数侧）—— 纯函数，不依赖 wx-server-sdk
 *
 * 必须和 miniprogram/utils/ugc.js 的枚举保持一致。
 * tools/test_ugc.js 会逐项比对两边的词表，改一处忘另一处会直接测试失败。
 *
 * 校验原则：
 *   1. 客户端传来的字段一律不信任：该裁剪的裁剪、该归一化的归一化。
 *   2. shop_name / area 这类「可以推导」的字段不采信客户端 —— 提交菜品时
 *      由服务器按 shop_id 回填，避免把菜挂到 A 店却显示 B 店名。
 *   3. 长度按字符数（不是 UTF-16 码元）算，emoji 不该算 2 个字。
 */

const AREAS = ['食堂', '堕落街', '校外'];
const SPICY_ENUM = ['不辣', '微辣', '中辣', '重辣'];
const MEAT_ENUM = ['荤', '素', '不限'];
const MAIN_FOOD_ENUM = ['米饭', '面', '粉', '粥', '不限'];
const MEAL_ENUM = ['早', '中', '晚'];
const ALLERGEN_ENUM = ['花生', '鸡蛋', '奶', '麸质', '大豆', '鱼', '虾', '坚果'];
// 与小程序筛选面板（utils/filter-options.js）完全一致
const FLAVOR_ENUM = ['重口', '家常', '下饭', '汤面'];
const EAT_ENUM = ['热乎', '饱腹', '解馋', '早餐', '小吃', '甜点', '奶茶', '烤肉'];
const COLLECTIONS = ['shops', 'dishes'];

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
  maxIdLen: 64,
};

function trim(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function charLen(v) {
  return Array.from(String(v == null ? '' : v)).length;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

/** 坐标专用：null / '' 是「没选点」，不能 Number(null) === 0 当成赤道 */
function coord(v) {
  if (v === null || v === undefined || v === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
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

function validateShop(input) {
  const s = input || {};
  const shopName = trim(s.shop_name);
  const nameLen = charLen(shopName);
  if (nameLen < LIMITS.shopNameMin || nameLen > LIMITS.shopNameMax) {
    return fail('shop_name', `店铺名称需要 ${LIMITS.shopNameMin}–${LIMITS.shopNameMax} 个字`);
  }
  const address = trim(s.address);
  const addrLen = charLen(address);
  if (addrLen < LIMITS.addressMin || addrLen > LIMITS.addressMax) {
    return fail('address', `地址需要 ${LIMITS.addressMin}–${LIMITS.addressMax} 个字`);
  }
  if (!AREAS.includes(s.area)) {
    return fail('area', '请选择店铺所在片区');
  }
  const latitude = coord(s.latitude);
  const longitude = coord(s.longitude);
  if (!(latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180)) {
    return fail('location', '店铺经纬度不合法，请用地图重新选点');
  }
  return {
    ok: true,
    value: {
      shop_name: shopName,
      address,
      area: s.area,
      latitude,
      longitude,
      location_name: trim(s.location_name).slice(0, 40),
    },
  };
}

function validateDish(input) {
  const d = input || {};
  const name = trim(d.dish_name);
  const nameLen = charLen(name);
  if (nameLen < LIMITS.dishNameMin || nameLen > LIMITS.dishNameMax) {
    return fail('dish_name', `菜品名称需要 ${LIMITS.dishNameMin}–${LIMITS.dishNameMax} 个字`);
  }
  const price = num(d.price);
  if (!(price >= LIMITS.priceMin && price <= LIMITS.priceMax)) {
    return fail('price', `价格需要是 ${LIMITS.priceMin}–${LIMITS.priceMax} 之间的数字`);
  }
  if (!SPICY_ENUM.includes(d.is_spicy)) return fail('is_spicy', '辣度取值不合法');
  if (!MEAT_ENUM.includes(d.is_meat)) return fail('is_meat', '荤素取值不合法');
  if (!MAIN_FOOD_ENUM.includes(d.main_food)) return fail('main_food', '主食取值不合法');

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

  const shopId = trim(d.shop_id);
  if (!shopId || shopId.length > LIMITS.maxIdLen) {
    return fail('shop_id', '缺少店铺信息，请回到第 1 步重选');
  }

  // 图片必须是云存储 fileID：只接受 cloud:// 开头，防止把外链图片塞进来
  const images = Array.isArray(d.image_urls)
    ? d.image_urls.filter((x) => typeof x === 'string' && x.indexOf('cloud://') === 0)
    : [];
  if (images.length < 1) return fail('image_urls', '至少上传 1 张菜品照片');
  if (images.length > LIMITS.maxImages) {
    return fail('image_urls', `最多上传 ${LIMITS.maxImages} 张照片`);
  }

  return {
    ok: true,
    value: {
      shop_id: shopId,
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
      image_urls: images,
    },
  };
}

function validateReview(input) {
  const r = input || {};
  if (!COLLECTIONS.includes(r.collection)) {
    return fail('collection', '审核对象只能是 shops 或 dishes');
  }
  const id = trim(r.id);
  if (!id || id.length > LIMITS.maxIdLen) return fail('id', '缺少要审核的记录 id');
  if (!['approved', 'rejected'].includes(r.decision)) {
    return fail('decision', '审核结论不合法');
  }
  let reason = trim(r.reason);
  if (r.decision === 'rejected') {
    if (!reason) return fail('reason', '驳回必须写原因（会展示给投稿人）');
    if (charLen(reason) > 100) reason = Array.from(reason).slice(0, 100).join('');
  } else {
    reason = '';
  }
  return { ok: true, value: { collection: r.collection, id, decision: r.decision, reason } };
}

module.exports = {
  AREAS,
  SPICY_ENUM,
  MEAT_ENUM,
  MAIN_FOOD_ENUM,
  MEAL_ENUM,
  ALLERGEN_ENUM,
  FLAVOR_ENUM,
  EAT_ENUM,
  LIMITS,
  charLen,
  validateShop,
  validateDish,
  validateReview,
};
