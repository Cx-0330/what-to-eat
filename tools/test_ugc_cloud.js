#!/usr/bin/env node
/**
 * 云函数 ugc 的端到端模拟测试（不连微信云端）
 *
 * 为什么需要它：
 *   tools/test_ugc.js 只测纯函数。真正容易出错的是「云函数怎么把这些纯函数串起来」：
 *   鉴权顺序、限额、查重、机审拦截后要不要删图、店铺/菜品审核的先后依赖、
 *   店铺驳回的级联下架……这些只有把 index.js 真跑一遍才看得见。
 *
 * 做法：
 *   用一个内存版「云开发 SDK」替身（db / openapi / getWXContext），
 *   通过 Module._load 拦截 require('wx-server-sdk')，然后直接调用 exports.main。
 *   它不验证微信接口本身，只验证我们自己的编排逻辑。
 *
 * 用法: node tools/test_ugc_cloud.js
 * 退出码: 0 全通过 / 1 有失败
 */

const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else {
    fail++;
    failures.push(`${name}${detail ? ' —— ' + detail : ''}`);
    console.log(`  ❌ ${name}${detail ? ' —— ' + detail : ''}`);
  }
}

function section(t) { console.log(`\n${t}`); }

// ─────────────────────────────────────────────── 内存版云开发 SDK

const ctx = { openid: 'user-1' };
const deletedFiles = [];

function clone(row) {
  return Object.assign({}, row);
}

function toNum(v) {
  if (v instanceof Date) return v.getTime();
  return Number(v);
}

function matchCond(row, cond) {
  return Object.keys(cond).every((field) => {
    const expected = cond[field];
    const actual = row[field];
    if (expected && typeof expected === 'object' && expected.__op) {
      if (expected.__op === 'gte') return toNum(actual) >= toNum(expected.value);
      if (expected.__op === 'in') return expected.value.includes(actual);
      if (expected.__op === 'exists') return (actual !== undefined) === Boolean(expected.value);
      return false;
    }
    return actual === expected;
  });
}

class Query {
  constructor(collection, cond) {
    this.collection = collection;
    this.cond = cond || {};
    this._order = null;
    this._skip = 0;
    this._limit = null;
  }

  orderBy(field, dir) { this._order = [field, dir]; return this; }
  skip(n) { this._skip = Number(n) || 0; return this; }
  limit(n) { this._limit = Number(n) || 0; return this; }

  _matched() {
    let rows = this.collection._rows().filter((r) => matchCond(r, this.cond));
    if (this._order) {
      const [field, dir] = this._order;
      rows = rows.slice().sort((a, b) => {
        const av = a[field];
        const bv = b[field];
        const an = av instanceof Date ? av.getTime() : av;
        const bn = bv instanceof Date ? bv.getTime() : bv;
        if (an === bn) return 0;
        const r = an > bn ? 1 : -1;
        return dir === 'desc' ? -r : r;
      });
    }
    const end = this._limit ? this._skip + this._limit : undefined;
    return rows.slice(this._skip, end);
  }

  async get() { return { data: this._matched().map(clone) }; }

  async count() { return { total: this.collection._rows().filter((r) => matchCond(r, this.cond)).length }; }

  async update({ data }) {
    let updated = 0;
    this.collection._rows().forEach((r) => {
      if (!matchCond(r, this.cond)) return;
      Object.assign(r, data);
      updated++;
    });
    return { stats: { updated } };
  }

  async remove() {
    const keep = [];
    let removed = 0;
    this.collection._rows().forEach((r) => {
      if (matchCond(r, this.cond)) removed++;
      else keep.push(r);
    });
    this._setRows(keep);
    return { stats: { removed } };
  }

  _setRows(rows) { this.collection._setRows(rows); }
}

let seq = 0;

class Collection {
  constructor(db, name) {
    this.db = db;
    this.name = name;
  }

  _rows() {
    if (!this.db.data[this.name]) {
      const err = new Error(`[ResourceNotFound] Db or Table not exist: ${this.name}`);
      err.errCode = -502005;
      throw err;
    }
    return this.db.data[this.name];
  }

  _setRows(rows) { this.db.data[this.name] = rows; }

  where(cond) { return new Query(this, cond); }
  orderBy(field, dir) { return new Query(this, {}).orderBy(field, dir); }

  async add({ data }) {
    const _id = data._id || `id_${++seq}`;
    this._rows().push(Object.assign({}, data, { _id }));
    return { _id };
  }

  doc(id) {
    const col = this;
    return {
      async get() {
        const row = col._rows().find((r) => r._id === id);
        if (!row) {
          const err = new Error('document not exists');
          err.errCode = -1;
          throw err;
        }
        return { data: clone(row) };
      },
      async update({ data }) {
        const row = col._rows().find((r) => r._id === id);
        if (row) Object.assign(row, data);
        return { stats: { updated: row ? 1 : 0 } };
      },
      async remove() {
        const rows = col._rows().filter((r) => r._id !== id);
        col._setRows(rows);
        return { stats: { removed: 1 } };
      },
    };
  }

  async count() { return { total: this._rows().length }; }
}

const db = {
  data: {
    users: [],
    shops: [],
    dishes: [],
    tastes: [],
    records: [],
  },
  command: {
    gte: (value) => ({ __op: 'gte', value }),
    in: (value) => ({ __op: 'in', value }),
    exists: (value) => ({ __op: 'exists', value }),
  },
  Geo: {
    Point: (longitude, latitude) => ({ type: 'Point', coordinates: [longitude, latitude] }),
  },
  collection(name) { return new Collection(this, name); },
  async createCollection(name) {
    if (this.data[name]) {
      const err = new Error('collection already exists');
      err.errCode = -501001;
      throw err;
    }
    this.data[name] = [];
  },
};

const fakeCloud = {
  DYNAMIC_CURRENT_ENV: 'test-env',
  init() {},
  database() { return db; },
  getWXContext() { return { OPENID: ctx.openid }; },
  async downloadFile({ fileID }) {
    if (/huge/.test(fileID)) return { fileContent: Buffer.alloc(1024 * 1024 + 16) };
    if (/bad/.test(fileID)) return { fileContent: Buffer.from('BAD_IMAGE') };
    return { fileContent: Buffer.from('IMAGE_OK') };
  },
  async deleteFile({ fileList }) {
    deletedFiles.push(...fileList);
    return { fileList: fileList.map((fileID) => ({ fileID, status: 0 })) };
  },
  openapi: {
    security: {
      async msgSecCheck({ content }) {
        if (/违规|广告/.test(content)) {
          return { errcode: 0, result: { suggest: 'risky', label: '广告' } };
        }
        if (/待复核/.test(content)) {
          return { errcode: 0, result: { suggest: 'review', label: '疑似' } };
        }
        return { errcode: 0, result: { suggest: 'pass', label: '100' } };
      },
      async imgSecCheck({ media }) {
        const text = media && media.value ? media.value.toString('utf8') : '';
        if (text.indexOf('BAD_IMAGE') >= 0) return { errcode: 87014 };
        return { errcode: 0 };
      },
    },
  },
};

// 拦截 require('wx-server-sdk')，只对被测试的云函数生效
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'wx-server-sdk') return fakeCloud;
  return origLoad.call(this, request, parent, isMain);
};

process.env.ADMIN_OPENIDS = 'admin-1';
process.env.UGC_DAILY_LIMIT = '50';

const ugcFn = require(path.join(ROOT, 'cloudfunctions/ugc/index.js'));

Module._load = origLoad;

function as(openid) { ctx.openid = openid; }

async function call(action, data) {
  return ugcFn.main(Object.assign({ action }, data || {}));
}

function shopInput(extra) {
  return Object.assign({
    shop_name: '三食堂 · 小锅米线',
    address: '三食堂二楼 12 号窗口',
    area: '食堂',
    latitude: 30.5123,
    longitude: 114.4123,
    location_name: '三食堂',
  }, extra || {});
}

function dishInput(shopId, extra) {
  return Object.assign({
    shop_id: shopId,
    dish_name: '酸汤肥牛米线',
    price: 15,
    is_spicy: '微辣',
    is_meat: '荤',
    main_food: '面',
    flavor_tags: ['重口', '汤面'],
    eat_tags: ['热乎', '解馋'],
    meal: ['早', '中', '晚'],
    allergens: ['花生'],
    note: '',
    image_urls: ['cloud://env/1.jpg'],
  }, extra || {});
}

function findOne(collection, pred) {
  return db.data[collection].find(pred);
}

(async () => {
  console.log('='.repeat(64));
  console.log('云函数 ugc 端到端模拟（内存 DB + 假 openapi）');
  console.log('='.repeat(64));

  // ─────────────────────────── 1. 身份
  section('【1】身份与管理员判定');

  const who1 = await call('whoami');
  check('whoami 返回 openid', who1.ok && who1.openid === 'user-1');
  check('普通用户 isAdmin=false', who1.isAdmin === false);
  check('users 集合自动建了用户档案',
    db.data.users.some((u) => u._openid === 'user-1' && u.role === 'user'));

  as('admin-1');
  const who2 = await call('whoami');
  check('环境变量 ADMIN_OPENIDS 生效', who2.ok && who2.isAdmin === true);

  // ─────────────────────────── 2. 提交店铺
  section('【2】提交店铺：校验 / 机审 / 落库');

  as('user-1');
  const badShop = await call('submitShop', { shop: shopInput({ latitude: null }) });
  check('缺坐标被拒', badShop.ok === false && badShop.code === 'BAD_REQUEST',
    `${badShop.code} / ${badShop.message}`);
  check('被拒时没有落库', db.data.shops.length === 0);

  const riskyShop = await call('submitShop', { shop: shopInput({ shop_name: '违规广告店' }) });
  check('违规店名被机审拦截', riskyShop.ok === false && riskyShop.code === 'CONTENT_RISKY',
    riskyShop.code);
  check('被机审拦截时没有落库', db.data.shops.length === 0);

  const shopRes = await call('submitShop', { shop: shopInput() });
  check('合法店铺提交成功', shopRes.ok === true && shopRes.shop.status === 'pending',
    JSON.stringify(shopRes).slice(0, 120));
  const shopId = shopRes.shop.id;
  const shopDoc = findOne('shops', (s) => s._id === shopId);
  check('店铺写入 owner_openid', shopDoc.owner_openid === 'user-1');
  check('经纬度存成 GeoPoint（lng, lat）',
    shopDoc.location && shopDoc.location.type === 'Point'
    && shopDoc.location.coordinates[0] === 114.4123
    && shopDoc.location.coordinates[1] === 30.5123,
    JSON.stringify(shopDoc.location));
  check('同时冗余数字经纬度', shopDoc.latitude === 30.5123 && shopDoc.longitude === 114.4123);
  check('状态是 pending', shopDoc.status === 'pending');
  check('机审留痕写入 audit', shopDoc.audit && shopDoc.audit.text === 'pass');

  const dupShop = await call('submitShop', { shop: shopInput() });
  check('同名店铺重复提交被拒', dupShop.ok === false && dupShop.code === 'DUPLICATE');

  // ─────────────────────────── 3. 提交菜品
  section('【3】提交菜品：店铺归属 / 查重 / 文本与图片机审');

  const badDish = await call('submitDish', { dish: dishInput(shopId, { image_urls: [] }) });
  check('没有图片被拒', badDish.ok === false && badDish.field === 'image_urls',
    `${badDish.code} / ${badDish.field}`);

  const notMineShop = await call('submitDish', { dish: dishInput('not-exist') });
  check('店铺不存在被拒', notMineShop.ok === false && notMineShop.code === 'NOT_FOUND');

  const riskyDish = await call('submitDish', {
    dish: dishInput(shopId, { dish_name: '广告套餐' }),
  });
  check('违规菜名被机审拦截', riskyDish.ok === false && riskyDish.code === 'CONTENT_RISKY');
  check('违规文本提交会删掉已上传图片', deletedFiles.includes('cloud://env/1.jpg'),
    deletedFiles.join(','));

  const badImage = await call('submitDish', {
    dish: dishInput(shopId, { dish_name: '图片测试菜', image_urls: ['cloud://env/bad.jpg'] }),
  });
  check('违规图片被拦截', badImage.ok === false && badImage.code === 'CONTENT_RISKY');
  check('违规图片被删除', deletedFiles.includes('cloud://env/bad.jpg'));

  const dishRes = await call('submitDish', { dish: dishInput(shopId) });
  check('合法菜品提交成功', dishRes.ok === true && dishRes.dish.status === 'pending');
  const dishId = dishRes.dish.id;
  const dishDoc = findOne('dishes', (d) => d._id === dishId);
  check('菜品写入 shop_id / 冗余店名 / 片区',
    dishDoc.shop_id === shopId && dishDoc.shop_name === '三食堂 · 小锅米线' && dishDoc.area === '食堂');
  check('菜品带 source=ugc 与 available=是',
    dishDoc.source === 'ugc' && dishDoc.available === '是');
  check('菜品状态是 pending', dishDoc.status === 'pending');
  check('图片机审结论写入 audit.img', Array.isArray(dishDoc.audit.img)
    && dishDoc.audit.img[0] === 'pass');

  const dupDish = await call('submitDish', { dish: dishInput(shopId) });
  check('同店同名菜重复提交被拒', dupDish.ok === false && dupDish.code === 'DUPLICATE');

  const bigImage = await call('submitDish', {
    dish: dishInput(shopId, { dish_name: '大图测试菜', image_urls: ['cloud://env/huge.jpg'] }),
  });
  check('超过 1MB 的图片转人工而不是直接拒',
    bigImage.ok === true && bigImage.needManual === true);
  const bigDoc = findOne('dishes', (d) => d.dish_name === '大图测试菜');
  check('超限图片在 audit.img 里标记 manual', bigDoc.audit.img[0] === 'manual');

  check('列表接口只返回 approved 的店铺',
    (await call('shops')).shops.length === 0);

  // 别人的待审店铺不能挂菜
  as('user-2');
  const otherShop = await call('submitDish', { dish: dishInput(shopId) });
  check('不能往别人待审的店里加菜', otherShop.ok === false
    && otherShop.code === 'SHOP_NOT_AVAILABLE', otherShop.code);

  // ─────────────────────────── 4. 我的投稿 / 待审列表 / 权限
  section('【4】我的投稿、待审列表与权限');

  as('user-1');
  const mine1 = await call('mySubmissions');
  check('我的投稿只含自己的店铺', mine1.ok && mine1.shops.length === 1,
    String(mine1.shops && mine1.shops.length));
  check('我的投稿含自己的 2 道菜', mine1.dishes.length === 2,
    String(mine1.dishes.length));
  check('我的投稿带状态与驳回原因字段',
    mine1.dishes.every((d) => d.status === 'pending' && typeof d.reject_reason === 'string'));

  as('user-2');
  const mine2 = await call('mySubmissions');
  check('别人看不到我的投稿', mine2.ok && mine2.dishes.length === 0 && mine2.shops.length === 0);

  const pendingDenied = await call('pendingList');
  check('普通用户读待审列表被拒', pendingDenied.ok === false && pendingDenied.code === 'NOT_ADMIN');

  as('admin-1');
  const pending = await call('pendingList');
  check('管理员能读待审店铺与菜品',
    pending.ok && pending.shops.length === 1 && pending.dishes.length === 2,
    `${pending.shops && pending.shops.length}/${pending.dishes && pending.dishes.length}`);
  check('待审菜品带所属店铺状态（审核员据此判断先后）',
    pending.dishes.every((d) => d.shop_status === 'pending'));

  const stats = await call('adminStats');
  check('adminStats 返回待审数量', stats.ok && stats.pendingShops === 1 && stats.pendingDishes === 2,
    `${stats.pendingShops}/${stats.pendingDishes}`);

  // ─────────────────────────── 5. 审核状态机与级联
  section('【5】审核：菜品依赖店铺、驳回原因、店铺驳回级联');

  as('user-1');
  const deniedReview = await call('review', {
    collection: 'dishes', id: dishId, decision: 'approved',
  });
  check('普通用户不能审核', deniedReview.ok === false && deniedReview.code === 'NOT_ADMIN');

  as('admin-1');
  const earlyDishApprove = await call('review', {
    collection: 'dishes', id: dishId, decision: 'approved',
  });
  check('店铺未通过时菜品不能通过', earlyDishApprove.ok === false
    && earlyDishApprove.code === 'SHOP_NOT_APPROVED', earlyDishApprove.code);

  const noReason = await call('review', {
    collection: 'shops', id: shopId, decision: 'rejected', reason: '',
  });
  check('驳回必须写原因', noReason.ok === false && noReason.code === 'BAD_REQUEST');

  const shopApprove = await call('review', {
    collection: 'shops', id: shopId, decision: 'approved',
  });
  check('店铺审核通过', shopApprove.ok && shopApprove.status === 'approved');
  check('通过后出现在可投稿店铺列表',
    (await call('shops')).shops.some((s) => s.id === shopId));

  const dishApprove = await call('review', {
    collection: 'dishes', id: dishId, decision: 'approved',
  });
  check('店铺通过后菜品可以通过', dishApprove.ok && dishApprove.status === 'approved');
  check('菜品文档状态更新为 approved',
    findOne('dishes', (d) => d._id === dishId).status === 'approved');
  check('审核人 openid 留痕',
    findOne('dishes', (d) => d._id === dishId).reviewer_openid === 'admin-1');

  const noChange = await call('review', {
    collection: 'dishes', id: dishId, decision: 'approved',
  });
  check('重复审核同一状态被拒（幂等）', noChange.ok === false && noChange.code === 'NO_CHANGE');

  // 把第二道菜也通过，再验证店铺驳回的级联
  const bigId = bigDoc._id;
  const bigApprove = await call('review', {
    collection: 'dishes', id: bigId, decision: 'approved',
  });
  check('第二道菜通过（带人工复核标记也能通过）', bigApprove.ok === true);

  // 再挂一道待审菜：店铺驳回时，待审的也要一起驳回，不能永远卡在待审
  const thirdDish = await call('submitDish', {
    dish: dishInput(shopId, { dish_name: '还没审的第三道菜' }),
  });
  check('已通过店铺可以继续加菜', thirdDish.ok === true);

  const shopReject = await call('review', {
    collection: 'shops', id: shopId, decision: 'rejected', reason: '地址与地图不符',
  });
  check('店铺驳回成功', shopReject.ok && shopReject.status === 'rejected');
  check('店铺驳回会级联处理该店全部已通过/待审菜品', shopReject.cascaded === 3,
    String(shopReject.cascaded));
  check('级联后的菜品状态是 rejected',
    db.data.dishes.filter((d) => d.shop_id === shopId)
      .every((d) => d.status === 'rejected'),
    JSON.stringify(db.data.dishes.map((d) => d.status)));
  check('级联驳回写明原因',
    db.data.dishes.every((d) => String(d.reject_reason).includes('店铺')));
  check('店铺驳回后不再出现在可投稿店铺列表',
    (await call('shops')).shops.length === 0);

  const approveAfterReject = await call('review', {
    collection: 'dishes', id: dishId, decision: 'approved',
  });
  check('店铺被驳回后菜品不能重新通过', approveAfterReject.ok === false
    && approveAfterReject.code === 'SHOP_NOT_APPROVED');

  const dishAfterShopReject = await call('submitDish', {
    dish: dishInput(shopId, { dish_name: '驳回店里的新菜' }),
  });
  check('店铺被驳回后不能再往店里加菜', dishAfterShopReject.ok === false
    && dishAfterShopReject.code === 'SHOP_NOT_AVAILABLE', dishAfterShopReject.code);

  // ─────────────────────────── 6. 我的投稿显示驳回原因
  section('【6】投稿人视角：状态与驳回原因');

  as('user-1');
  const mineAfter = await call('mySubmissions');
  const rejectedDish = mineAfter.dishes.find((d) => d.id === dishId);
  check('我的投稿能看到 rejected 状态', rejectedDish.status === 'rejected');
  check('我的投稿能看到驳回原因', rejectedDish.reject_reason.includes('店铺'));

  // ─────────────────────────── 7. 旧数据迁移
  section('【7】迁移：给旧菜单补 status=approved');

  db.data.dishes.push({
    _id: 'legacy-1',
    id: 'd999',
    name: '旧菜单测试菜',
    stall: '老店',
    location: '食堂',
    meal: '中|晚',
    price: 10,
    spicy: 0,
    meat: '素',
    staple: '饭',
    tags: '家常',
    allergens: '无',
    calories: 400,
    available: '是',
  });

  const migrateDenied = await call('migrate');
  check('普通用户不能迁移', migrateDenied.ok === false && migrateDenied.code === 'NOT_ADMIN');

  as('admin-1');
  const migrated = await call('migrate');
  check('迁移成功', migrated.ok === true);
  check('旧菜品被补上 approved', migrated.backfilled >= 1,
    String(migrated.backfilled));
  check('旧菜品文档真的有 status',
    findOne('dishes', (d) => d._id === 'legacy-1').status === 'approved');
  check('迁移是幂等的（再跑一次不再改）',
    (await call('migrate')).backfilled === 0);

  // ─────────────────────────── 8. 其他边界
  section('【8】其他边界');

  const unknown = await call('not-an-action');
  check('未知 action 被拒', unknown.ok === false && unknown.code === 'UNKNOWN_ACTION');

  const noOpenid = await (async () => {
    const saved = ctx.openid;
    ctx.openid = '';
    const r = await call('whoami');
    ctx.openid = saved;
    return r;
  })();
  check('拿不到 openid 时拒绝服务', noOpenid.ok === false && noOpenid.code === 'NO_OPENID');

  // 统计里能读到 5 个集合的数量
  check('adminStats 返回 5 个集合计数',
    stats.counts && stats.counts.dishes === 2 && stats.counts.shops === 1,
    JSON.stringify(stats.counts));

  // ─────────────────────────── 9. 读取层：只读 approved + 未迁移旧数据
  section('【9】读取层：approved 才进菜单，旧数据不消失');

  // 读取层是客户端代码（utils/dishes.js），只依赖 getApp()/wx 存储；
  // 这里用同一份内存 DB 把它真跑一遍，验证 where 条件不是「写着好看」。
  const storage = {};
  global.wx = {
    getStorageSync: (k) => (k in storage ? storage[k] : ''),
    setStorageSync: (k, v) => { storage[k] = v; },
    removeStorageSync: (k) => { delete storage[k]; },
  };
  global.getApp = () => ({
    globalData: {
      cloudReady: true,
      db,
      collections: { dishes: 'dishes' },
    },
  });

  db.data.dishes.push(
    {
      _id: 'u-ok',
      dish_name: '已过审的菜',
      shop_id: 's1',
      shop_name: '测试店',
      area: '食堂',
      price: 12,
      is_spicy: '不辣',
      is_meat: '素',
      main_food: '米饭',
      flavor_tags: ['家常'],
      eat_tags: ['热乎'],
      allergens: [],
      meal: ['中', '晚'],
      image_urls: ['cloud://env/ok.jpg'],
      available: '是',
      status: 'approved',
      source: 'ugc',
      created_at: new Date(),
    },
    {
      _id: 'u-pending',
      dish_name: '待审的菜',
      shop_id: 's1',
      shop_name: '测试店',
      area: '食堂',
      price: 12,
      is_spicy: '不辣',
      is_meat: '素',
      main_food: '米饭',
      flavor_tags: [],
      eat_tags: [],
      allergens: [],
      meal: ['中'],
      image_urls: [],
      available: '是',
      status: 'pending',
      source: 'ugc',
      created_at: new Date(),
    },
    {
      _id: 'u-rejected',
      dish_name: '被驳回的菜',
      shop_id: 's1',
      shop_name: '测试店',
      area: '食堂',
      price: 12,
      is_spicy: '不辣',
      is_meat: '素',
      main_food: '米饭',
      flavor_tags: [],
      eat_tags: [],
      allergens: [],
      meal: ['中'],
      image_urls: [],
      available: '是',
      status: 'rejected',
      source: 'ugc',
      created_at: new Date(),
    },
    {
      // 故意不写 status：模拟还没迁移的旧菜单
      _id: 'legacy-2',
      id: 'd998',
      name: '未迁移旧菜',
      stall: '老店',
      location: '食堂',
      meal: '中|晚',
      price: 9,
      spicy: 0,
      meat: '素',
      staple: '饭',
      tags: '家常',
      allergens: '无',
      calories: 380,
      available: '是',
    }
  );

  const dishesRepo = require(path.join(ROOT, 'miniprogram/utils/dishes.js'));
  dishesRepo.clearCache();
  const loaded = await dishesRepo.loadDishes(true);
  const loadedNames = loaded.dishes.map((d) => d.name);
  check('读取层只返回 approved 的 UGC 菜',
    loadedNames.includes('已过审的菜'), loadedNames.join(','));
  check('pending 不出现在菜单里', !loadedNames.includes('待审的菜'));
  check('rejected 不出现在菜单里', !loadedNames.includes('被驳回的菜'));
  check('未迁移的旧菜单仍能读到（不会因升级而空菜单）',
    loadedNames.includes('未迁移旧菜'), loadedNames.join(','));
  check('读取结果带 legacyStatus 标记', loaded.legacyStatus === true);
  check('UGC 图片被适配成 image 字段',
    loaded.dishes.find((d) => d.name === '已过审的菜').image === 'cloud://env/ok.jpg');
  check('读取来源是云端', loaded.source === 'cloud', loaded.source);

  // 迁移完成后（旧文档也补了 status）legacyStatus 应为 false
  findOne('dishes', (d) => d._id === 'legacy-2').status = 'approved';
  dishesRepo.clearCache();
  const loaded2 = await dishesRepo.loadDishes(true);
  check('迁移后不再标记 legacyStatus', loaded2.legacyStatus === false);
  check('迁移后旧菜单仍在菜单里', loaded2.dishes.some((d) => d.name === '未迁移旧菜'));

  // ─────────────────────────── 汇总
  console.log('\n' + '='.repeat(64));
  if (fail === 0) {
    console.log(`[通过] ${pass} 项云函数端到端断言全部通过`);
    process.exit(0);
  } else {
    console.log(`[失败] ${pass} 通过 / ${fail} 失败`);
    failures.forEach((f) => console.log('  ✗ ' + f));
    process.exit(1);
  }
})().catch((e) => {
  console.error('模拟过程抛出异常:', e);
  process.exit(1);
});
