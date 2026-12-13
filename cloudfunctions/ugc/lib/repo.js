/**
 * 数据访问层（云函数侧）
 *
 * 云函数用的是管理员权限，能读写所有集合 —— 所以这里的每个查询都必须自己
 * 带上 owner_openid / status 条件，不能假设「客户端会传对」。
 *
 * 集合：
 *   users   用户（_openid / nickname / avatar_url / role）
 *   shops   店铺（shop_name / address / location GeoPoint / owner_openid / status）
 *   dishes  菜品（旧菜单 16 字段 + UGC 新字段，靠 source 区分）
 */

const cloud = require('wx-server-sdk');
const rules = require('./rules');

const db = cloud.database();
const _ = db.command;

const C = {
  users: 'users',
  shops: 'shops',
  dishes: 'dishes',
  tastes: 'tastes',
  records: 'records',
};

// ─────────────────────────────────────────────── 用户

async function getUser(openid) {
  const res = await db.collection(C.users).where({ _openid: openid }).limit(1).get();
  return (res.data && res.data[0]) || null;
}

/**
 * 首次调用时建用户档案；之后只刷新 last_seen_at（和昵称/头像）。
 * 失败不阻塞主流程：users 集合没建时，内容提交仍然应该能用
 * （管理员可以靠环境变量 ADMIN_OPENIDS 先跑起来）。
 */
async function ensureUser(openid, profile) {
  try {
    const existing = await getUser(openid);
    const now = new Date();
    if (existing) {
      const patch = { last_seen_at: now };
      if (profile && typeof profile === 'object') {
        if (profile.nickname) patch.nickname = String(profile.nickname).slice(0, 32);
        if (profile.avatar_url) patch.avatar_url = String(profile.avatar_url);
      }
      await db.collection(C.users).doc(existing._id).update({ data: patch });
      return Object.assign({}, existing, patch);
    }
    const doc = {
      _openid: openid,
      nickname: (profile && String(profile.nickname || '').slice(0, 32)) || '',
      avatar_url: (profile && String(profile.avatar_url || '')) || '',
      role: 'user',
      created_at: now,
      last_seen_at: now,
    };
    const res = await db.collection(C.users).add({ data: doc });
    return Object.assign({ _id: res._id }, doc);
  } catch (err) {
    console.warn('[repo] users 集合不可用，跳过用户档案', err && (err.errMsg || err.message));
    return null;
  }
}

// ─────────────────────────────────────────────── 限额 / 查重

/** 最近 24 小时该用户提交了多少条（店铺 + 菜品） */
async function countRecent(openid) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [shops, dishes] = await Promise.all([
    db.collection(C.shops).where({
      owner_openid: openid,
      created_at: _.gte(since),
    }).count(),
    db.collection(C.dishes).where({
      owner_openid: openid,
      created_at: _.gte(since),
    }).count(),
  ]);
  return ((shops && shops.total) || 0) + ((dishes && dishes.total) || 0);
}

async function hasShopByName(openid, shopName) {
  const res = await db.collection(C.shops).where({
    owner_openid: openid,
    shop_name: shopName,
    status: _.in([rules.STATUS.PENDING, rules.STATUS.APPROVED]),
  }).count();
  return (res && res.total) > 0;
}

async function hasDishByName(openid, shopId, dishName) {
  const res = await db.collection(C.dishes).where({
    owner_openid: openid,
    shop_id: shopId,
    dish_name: dishName,
    status: _.in([rules.STATUS.PENDING, rules.STATUS.APPROVED]),
  }).count();
  return (res && res.total) > 0;
}

// ─────────────────────────────────────────────── 写入

async function addShop(openid, value, audit) {
  const doc = {
    shop_name: value.shop_name,
    address: value.address,
    area: value.area,
    // 官方 GeoPoint：注意参数顺序是 (longitude, latitude)
    location: db.Geo.Point(value.longitude, value.latitude),
    latitude: value.latitude,
    longitude: value.longitude,
    location_name: value.location_name || '',
    owner_openid: openid,
    status: rules.STATUS.PENDING,
    reject_reason: '',
    reviewed_at: null,
    reviewer_openid: '',
    created_at: new Date(),
    audit: audit || {},
  };
  const res = await db.collection(C.shops).add({ data: doc });
  return { id: res._id, shop_name: doc.shop_name, status: doc.status };
}

async function addDish(openid, value, shop, audit) {
  const doc = {
    // —— 表单字段（前台展示 / 审核台看的）——
    dish_name: value.dish_name,
    shop_id: value.shop_id,
    shop_name: shop.shop_name,   // 冗余：读列表时不用再 join，店名变更时由审核台重审
    area: shop.area,
    price: value.price,
    is_spicy: value.is_spicy,
    is_meat: value.is_meat,
    main_food: value.main_food,
    flavor_tags: value.flavor_tags,
    eat_tags: value.eat_tags,
    meal: value.meal,
    allergens: value.allergens,
    note: value.note,
    image_urls: value.image_urls,
    // —— 引擎需要的旧字段（由 dish-adapter 读取时转换）——
    available: '是',
    source: 'ugc',
    // —— 审核 ——
    status: rules.STATUS.PENDING,
    reject_reason: '',
    reviewed_at: null,
    reviewer_openid: '',
    owner_openid: openid,
    created_at: new Date(),
    audit: audit || {},
  };
  const res = await db.collection(C.dishes).add({ data: doc });
  return {
    id: res._id,
    dish_name: doc.dish_name,
    shop_id: doc.shop_id,
    shop_name: doc.shop_name,
    status: doc.status,
  };
}

// ─────────────────────────────────────────────── 读取

async function findShop(id) {
  if (!id) return null;
  try {
    const res = await db.collection(C.shops).doc(id).get();
    return res.data || null;
  } catch (err) {
    return null;
  }
}

async function getDoc(collection, id) {
  const col = collection === 'shops' ? C.shops : C.dishes;
  try {
    const res = await db.collection(col).doc(id).get();
    return res.data || null;
  } catch (err) {
    return null;
  }
}

async function listApprovedShops() {
  const res = await db.collection(C.shops)
    .where({ status: rules.STATUS.APPROVED })
    .orderBy('shop_name', 'asc')
    .limit(100)
    .get();
  return (res.data || []).map((s) => ({
    id: s._id,
    shop_name: s.shop_name,
    address: s.address,
    area: s.area,
    status: s.status,
  }));
}

function dishView(d) {
  return {
    id: d._id,
    dish_name: d.dish_name,
    shop_id: d.shop_id,
    shop_name: d.shop_name || '',
    area: d.area || '',
    price: d.price,
    is_spicy: d.is_spicy,
    is_meat: d.is_meat,
    main_food: d.main_food,
    flavor_tags: d.flavor_tags || [],
    eat_tags: d.eat_tags || [],
    meal: d.meal || [],
    allergens: d.allergens || [],
    note: d.note || '',
    image_urls: d.image_urls || [],
    status: d.status || rules.STATUS.PENDING,
    reject_reason: d.reject_reason || '',
    created_at: d.created_at || null,
    reviewed_at: d.reviewed_at || null,
    owner_openid: d.owner_openid || '',
  };
}

function shopView(s) {
  return {
    id: s._id,
    shop_name: s.shop_name,
    address: s.address,
    area: s.area,
    location_name: s.location_name || '',
    latitude: s.latitude,
    longitude: s.longitude,
    status: s.status || rules.STATUS.PENDING,
    reject_reason: s.reject_reason || '',
    created_at: s.created_at || null,
    reviewed_at: s.reviewed_at || null,
    owner_openid: s.owner_openid || '',
  };
}

/** 我的投稿：只查 owner_openid === 自己，不依赖客户端传参 */
async function listMine(openid) {
  const [dishRes, shopRes] = await Promise.all([
    db.collection(C.dishes)
      .where({ owner_openid: openid })
      .orderBy('created_at', 'desc')
      .limit(100)
      .get(),
    db.collection(C.shops)
      .where({ owner_openid: openid })
      .orderBy('created_at', 'desc')
      .limit(50)
      .get(),
  ]);
  return {
    dishes: (dishRes.data || []).map(dishView),
    shops: (shopRes.data || []).map(shopView),
  };
}

/** 待审核列表：店铺与菜品分开，菜品附上所属店铺状态（审核员据此判断能否通过） */
async function listPending() {
  const [shopRes, dishRes] = await Promise.all([
    db.collection(C.shops)
      .where({ status: rules.STATUS.PENDING })
      .orderBy('created_at', 'asc')
      .limit(50)
      .get(),
    db.collection(C.dishes)
      .where({ status: rules.STATUS.PENDING })
      .orderBy('created_at', 'asc')
      .limit(50)
      .get(),
  ]);

  const shops = shopRes.data || [];
  const dishes = dishRes.data || [];
  const shopIds = Array.from(new Set(dishes.map((d) => d.shop_id).filter(Boolean)));
  const shopMap = new Map();

  if (shopIds.length) {
    const res = await db.collection(C.shops).where({ _id: _.in(shopIds) }).limit(100).get();
    (res.data || []).forEach((s) => shopMap.set(s._id, s));
  }

  return {
    shops: shops.map(shopView),
    dishes: dishes.map((d) => {
      const view = dishView(d);
      const shop = shopMap.get(d.shop_id);
      view.shop_status = shop ? shop.status : '';
      view.shop_name = (shop && shop.shop_name) || view.shop_name;
      return view;
    }),
  };
}

// ─────────────────────────────────────────────── 审核

async function applyReview(params) {
  const { collection, id, decision, reason, reviewer } = params;
  const col = collection === 'shops' ? C.shops : C.dishes;
  const now = new Date();

  await db.collection(col).doc(id).update({
    data: {
      status: decision,
      reject_reason: decision === rules.STATUS.REJECTED ? reason : '',
      reviewed_at: now,
      reviewer_openid: reviewer,
    },
  });

  // 店铺被驳回 = 店不再上线，它名下的菜必须一起处理：
  //   - 已通过的菜下架（否则推荐里会出现「店不存在、菜还在」的悬空数据）
  //   - 待审的菜一并驳回（否则它们永远等不到能通过的那天，只会堆在审核台）
  let cascaded = 0;
  if (collection === 'shops' && decision === rules.STATUS.REJECTED) {
    try {
      const res = await db.collection(C.dishes)
        .where({
          shop_id: id,
          status: _.in([rules.STATUS.APPROVED, rules.STATUS.PENDING]),
        })
        .update({
          data: {
            status: rules.STATUS.REJECTED,
            reject_reason: '所属店铺已下架或驳回，菜品一并驳回',
            reviewed_at: now,
            reviewer_openid: reviewer,
          },
        });
      cascaded = (res && res.stats && res.stats.updated) || 0;
    } catch (err) {
      console.warn('[repo] 级联下架菜品失败', err && (err.errMsg || err.message));
    }
  }

  return { id, status: decision, cascaded };
}

// ─────────────────────────────────────────────── 统计 / 迁移

async function stats() {
  const names = [C.users, C.shops, C.dishes, C.tastes, C.records];
  const counts = {};
  for (const name of names) {
    try {
      const res = await db.collection(name).count();
      counts[name] = (res && res.total) || 0;
    } catch (err) {
      counts[name] = null;   // 集合不存在
    }
  }
  let pendingShops = null;
  let pendingDishes = null;
  try {
    const res = await db.collection(C.shops).where({ status: rules.STATUS.PENDING }).count();
    pendingShops = (res && res.total) || 0;
  } catch (err) { /* 集合不存在 */ }
  try {
    const res = await db.collection(C.dishes).where({ status: rules.STATUS.PENDING }).count();
    pendingDishes = (res && res.total) || 0;
  } catch (err) { /* 集合不存在 */ }
  return { counts, pendingShops, pendingDishes };
}

/**
 * 迁移：给没有 status 的旧菜单补 approved。
 *
 * 为什么必须做：旧菜单的文档没有 status 字段，读取层虽然做了兼容，
 * 但「已通过」查询拿不到它们；迁移后查询只有一条路径，行为最可预期。
 * 这个操作是幂等的，重复跑不会改任何已迁移的数据。
 */
async function migrate() {
  const created = [];
  for (const name of [C.users, C.shops]) {
    try {
      await db.createCollection(name);
      created.push(name);
    } catch (err) {
      const msg = String((err && (err.errMsg || err.message)) || '');
      if (!/already exist|已存在|-501001|ResourceUnavailable/i.test(msg)) {
        console.warn('[repo] 创建集合失败', name, msg);
      }
    }
  }

  let backfilled = 0;
  try {
    const res = await db.collection(C.dishes)
      .where({ status: _.exists(false) })
      .update({ data: { status: rules.STATUS.APPROVED } });
    backfilled = (res && res.stats && res.stats.updated) || 0;
  } catch (err) {
    console.warn('[repo] 回填 dishes.status 失败', err && (err.errMsg || err.message));
  }

  const after = await stats();
  return { created, backfilled, counts: after.counts };
}

module.exports = {
  C,
  getUser,
  ensureUser,
  countRecent,
  hasShopByName,
  hasDishByName,
  addShop,
  addDish,
  findShop,
  getDoc,
  listApprovedShops,
  listMine,
  listPending,
  applyReview,
  stats,
  migrate,
};
