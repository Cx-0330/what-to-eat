#!/usr/bin/env node
/**
 * UGC 共建链路离线测试 —— 纯函数层 + 前后端契约一致性
 *
 * 覆盖什么：
 *   1. 字段枚举：小程序 utils/ugc.js 与云函数 lib/validate.js 必须逐项一致
 *      （两份代码物理隔离，靠这条断言防「改一处忘一处」）
 *   2. 校验：店铺/菜品/审核入参的边界（价格、图片数、标签、经纬度…）
 *   3. 适配层：UGC 文档 ↔ 推荐引擎 16 字段模型的映射（含过敏原安全项）
 *   4. 引擎：pending / rejected 菜品绝不进入候选池
 *   5. 云函数规则：机审结论映射、审核状态机、管理员判定、限额
 *
 * 用法: node tools/test_ugc.js
 * 退出码: 0 全通过 / 1 有失败
 */

const path = require('path');

const ROOT = path.join(__dirname, '..');
const ugc = require(path.join(ROOT, 'miniprogram/utils/ugc'));
const adapter = require(path.join(ROOT, 'miniprogram/utils/dish-adapter'));
const engine = require(path.join(ROOT, 'miniprogram/utils/recommend'));
const cloudValidate = require(path.join(ROOT, 'cloudfunctions/ugc/lib/validate'));
const cloudRules = require(path.join(ROOT, 'cloudfunctions/ugc/lib/rules'));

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

function sameList(a, b) {
  return Array.isArray(a) && Array.isArray(b)
    && a.length === b.length && a.every((x, i) => x === b[i]);
}

// ─────────────────────────────────────────────── 1. 契约一致性
section('【1】前后端词表一致性（小程序 ↔ 云函数）');

check('辣度枚举一致', sameList(ugc.SPICY_ENUM, cloudValidate.SPICY_ENUM),
  `${ugc.SPICY_ENUM} vs ${cloudValidate.SPICY_ENUM}`);
check('荤素枚举一致', sameList(ugc.MEAT_ENUM, cloudValidate.MEAT_ENUM));
check('主食枚举一致', sameList(ugc.MAIN_FOOD_ENUM, cloudValidate.MAIN_FOOD_ENUM));
check('餐段枚举一致', sameList(ugc.MEAL_ENUM, cloudValidate.MEAL_ENUM));
check('过敏原枚举一致', sameList(ugc.ALLERGEN_ENUM, cloudValidate.ALLERGEN_ENUM));
check('风味标签与筛选面板一致（客户端）',
  sameList(ugc.FLAVOR_ENUM, cloudValidate.FLAVOR_ENUM),
  `${ugc.FLAVOR_ENUM} vs ${cloudValidate.FLAVOR_ENUM}`);
check('吃法标签与筛选面板一致（客户端）',
  sameList(ugc.EAT_ENUM, cloudValidate.EAT_ENUM));
check('片区枚举一致', sameList(ugc.AREAS, cloudValidate.AREAS));
check('长度/数量上限一致',
  ugc.LIMITS.maxImages === cloudValidate.LIMITS.maxImages
  && ugc.LIMITS.priceMin === cloudValidate.LIMITS.priceMin
  && ugc.LIMITS.priceMax === cloudValidate.LIMITS.priceMax
  && ugc.LIMITS.noteMax === cloudValidate.LIMITS.noteMax,
  JSON.stringify(ugc.LIMITS) + ' vs ' + JSON.stringify(cloudValidate.LIMITS));

// ─────────────────────────────────────────────── 2. 店铺校验
section('【2】店铺校验');

const goodShop = {
  shop_name: '三食堂 · 小锅米线',
  address: '三食堂二楼东侧 12 号窗口',
  area: '食堂',
  latitude: 30.5123,
  longitude: 114.4123,
  location_name: '三食堂',
};

check('合法店铺通过', ugc.validateShop(goodShop).ok);
check('店铺名 1 个字被拒', !ugc.validateShop(Object.assign({}, goodShop, { shop_name: '面' })).ok);
check('店铺名 25 个字被拒', !ugc.validateShop(Object.assign({}, goodShop, {
  shop_name: '店'.repeat(25),
})).ok);
check('店铺名首尾空格被裁剪',
  ugc.validateShop(Object.assign({}, goodShop, { shop_name: '  好吃店  ' })).value.shop_name === '好吃店');
check('未选片区被拒', !ugc.validateShop(Object.assign({}, goodShop, { area: '教学楼' })).ok);
check('没有经纬度被拒', !ugc.validateShop(Object.assign({}, goodShop, {
  latitude: null, longitude: null,
})).ok);
check('纬度越界被拒', !ugc.validateShop(Object.assign({}, goodShop, { latitude: 91 })).ok);
check('服务端同样拒绝无坐标店铺',
  !cloudValidate.validateShop(Object.assign({}, goodShop, { latitude: undefined })).ok);

// ─────────────────────────────────────────────── 3. 菜品校验
section('【3】菜品校验');

function goodDish(extra) {
  return Object.assign({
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
    image_urls: ['cloud://env.bucket/ugc/1.jpg'],
  }, extra || {});
}

const okDish = ugc.validateDish(goodDish());
check('合法菜品通过', okDish.ok, JSON.stringify(okDish));
check('价格按两位小数归一', ugc.validateDish(goodDish({ price: '15.239' })).value.price === 15.24);
check('价格 0 被拒', !ugc.validateDish(goodDish({ price: 0 })).ok);
check('价格 1000 被拒', !ugc.validateDish(goodDish({ price: 1000 })).ok);
check('非数字价格被拒', !ugc.validateDish(goodDish({ price: '十五' })).ok);
check('辣度枚举外被拒', !ugc.validateDish(goodDish({ is_spicy: '变态辣' })).ok);
check('荤素枚举外被拒', !ugc.validateDish(goodDish({ is_meat: '半荤' })).ok);
check('主食枚举外被拒', !ugc.validateDish(goodDish({ main_food: '馒头' })).ok);
check('词表外的标签被丢弃（而不是放行）',
  ugc.validateDish(goodDish({ flavor_tags: ['重口', '很好吃'] })).value.flavor_tags.join() === '重口');
check('重复标签去重',
  ugc.validateDish(goodDish({ flavor_tags: ['重口', '重口'] })).value.flavor_tags.length === 1);
check('标签超过 4 个被拒',
  !ugc.validateDish(goodDish({ eat_tags: ['热乎', '饱腹', '解馋', '早餐', '小吃'] })).ok);
check('餐段过滤非法值',
  ugc.validateDish(goodDish({ meal: ['早', '宵夜'] })).value.meal.join() === '早');
check('过敏原过滤非法值',
  ugc.validateDish(goodDish({ allergens: ['花生', '香菜'] })).value.allergens.join() === '花生');
check('备注超 60 字被拒', !ugc.validateDish(goodDish({ note: '好'.repeat(61) })).ok);
check('没有图片被拒（客户端按本地张数判）',
  !ugc.validateDish(goodDish({ image_urls: [] }), { imageCount: 0 }).ok);
check('4 张图片被拒',
  !ugc.validateDish(goodDish({
    image_urls: ['cloud://a/1', 'cloud://a/2', 'cloud://a/3', 'cloud://a/4'],
  })).ok);
check('服务端拒绝非 cloud:// 的外链图片',
  !cloudValidate.validateDish(goodDish({ image_urls: ['https://evil.example/a.jpg'] })).ok);
check('服务端接受 cloud:// fileID',
  cloudValidate.validateDish(goodDish({ shop_id: 'shop-1' })).ok);
check('服务端要求 shop_id',
  !cloudValidate.validateDish(goodDish({ shop_id: '' })).ok);
check('客户端不要求 shop_id（由页面上下文补）', ugc.validateDish(goodDish()).ok);

// ─────────────────────────────────────────────── 4. 载荷构建
section('【4】载荷构建（页面 → 云函数）');

const shopPayload = ugc.buildShopPayload({
  shop_name: '  某某店  ',
  address: ' 一食堂  ',
  area: '食堂',
  latitude: '30.5',
  longitude: '114.4',
  location_name: '一食堂',
});
check('店铺载荷裁剪首尾空格', shopPayload.shop_name === '某某店'
  && shopPayload.address === '一食堂');
check('店铺载荷经纬度转数字', shopPayload.latitude === 30.5 && shopPayload.longitude === 114.4);

const dishPayload = ugc.buildDishPayload(
  Object.assign(goodDish(), {
    dish_name: '  酸汤肥牛米线 ',
    price: '15',
    shop_id: 'ignored',
    shop_name: 'ignored',
  }),
  { shopId: 'shop-1' }
);
check('菜品载荷用上下文 shopId（不信表单里的 shop_id）', dishPayload.shop_id === 'shop-1');
check('菜品载荷不携带客户端 shop_name（防伪造店名）',
  dishPayload.shop_name === undefined);
check('菜品载荷裁剪菜名', dishPayload.dish_name === '酸汤肥牛米线');

// ─────────────────────────────────────────────── 5. 适配层
section('【5】UGC 文档 → 推荐引擎字段（dish-adapter）');

const legacyDoc = {
  id: 'd101', name: '牛肉米线', stall: '小锅米线', location: '食堂',
  meal: '早|中|晚', price: 12, spicy: 1, meat: '荤', staple: '粉',
  tags: '重口|汤面', allergens: '无', calories: 520, available: '是',
};
const legacyDish = adapter.normalize(legacyDoc);
check('旧菜单文档不被误判为 UGC', adapter.isUgcDoc(legacyDoc) === false);
check('旧菜单映射后字段不变',
  legacyDish.name === '牛肉米线' && legacyDish.stall === '小锅米线'
  && legacyDish.spicy === 1 && legacyDish.available === '是');
check('旧菜单没有 status 也视为已通过', legacyDish.status === 'approved' && adapter.isVisible(legacyDish));

const ugcDoc = {
  _id: 'ugc-1',
  dish_name: '酸汤肥牛米线',
  shop_id: 'shop-1',
  shop_name: '三食堂 · 小锅米线',
  area: '食堂',
  price: 15,
  is_spicy: '微辣',
  is_meat: '不限',
  main_food: '米饭',
  flavor_tags: ['重口', '汤面'],
  eat_tags: ['热乎', '解馋'],
  allergens: ['花生', '奶'],
  meal: ['早', '中'],
  image_urls: ['cloud://a/1.jpg', 'cloud://a/2.jpg'],
  note: '可加辣',
  status: 'approved',
  available: '是',
};
const dish = adapter.ugcToDish(ugcDoc);
check('UGC 文档被识别', adapter.isUgcDoc(ugcDoc) === true);
check('id 取 _id', dish.id === 'ugc-1');
check('name ← dish_name', dish.name === '酸汤肥牛米线');
check('stall ← shop_name', dish.stall === '三食堂 · 小锅米线');
check('辣度枚举 → 0..3', dish.spicy === 1);
check('荤素「不限」→「荤素」（引擎通用值）', dish.meat === '荤素');
check('主食「米饭」→「饭」', dish.staple === '饭');
check('标签 = 风味 + 吃法', dish.tags.join() === '重口,汤面,热乎,解馋');
check('过敏原数组 → 竖线字符串', dish.allergens === '花生|奶');
check('餐段数组 → 竖线字符串', dish.meal === '早|中');
check('图片取第一张做封面', dish.image === 'cloud://a/1.jpg' && dish.imageUrls.length === 2);
check('UGC 标记与状态透传', dish.ugc === true && dish.status === 'approved');
check('无过敏原时写「无」（引擎按无处理）',
  adapter.ugcToDish(Object.assign({}, ugcDoc, { allergens: [] })).allergens === '无');

check('pending 不可见', adapter.isVisible({ status: 'pending' }) === false);
check('rejected 不可见', adapter.isVisible({ status: 'rejected' }) === false);
check('approved 可见', adapter.isVisible({ status: 'approved' }) === true);
check('没有 status 的旧数据可见', adapter.isVisible({}) === true);

// ─────────────────────────────────────────────── 6. 引擎状态闸门
section('【6】推荐引擎：未过审的菜绝不进入候选池');

const profile = {
  likeTags: [], avoidTags: [], allergens: [], avoidStaples: [],
  maxSpicy: 3, budget: 0, updatedAt: 0,
};

const approvedDish = adapter.ugcToDish(Object.assign({}, ugcDoc, {
  _id: 'ok-1', dish_name: '已过审的菜', image_urls: [],
}));
const pendingDish = adapter.ugcToDish(Object.assign({}, ugcDoc, {
  _id: 'pending-1', dish_name: '待审的菜', status: 'pending',
}));
const rejectedDish = adapter.ugcToDish(Object.assign({}, ugcDoc, {
  _id: 'rejected-1', dish_name: '被驳回的菜', status: 'rejected',
}));

const r = engine.recommend(
  [approvedDish, pendingDish, rejectedDish],
  profile,
  [],
  { narrow: {}, meal: [] }
);
check('只有已过审的菜能被推荐', r.ok && r.main && r.main.id === 'ok-1',
  r.main && r.main.id);
check('pending 被排除并计入 unapproved',
  r.counts.unapproved === 2, JSON.stringify(r.counts));

const rAllPending = engine.recommend([pendingDish], profile, [], { narrow: {}, meal: [] });
check('全部待审时不出结果', rAllPending.ok === false, rAllPending.message);

// 过敏原安全项：UGC 声明含花生 → 对花生过敏的用户永远推不到
const peanutProfile = Object.assign({}, profile, { allergens: ['花生'] });
const rAllergy = engine.recommend([approvedDish], peanutProfile, [], { narrow: {}, meal: [] });
check('UGC 声明含花生时，对花生过敏的人推不到（安全项）',
  rAllergy.ok === false && rAllergy.counts.allergen === 1,
  JSON.stringify(rAllergy.counts));

// ─────────────────────────────────────────────── 7. 机审规则
section('【7】内容安全规则（云函数 rules）');

check('msgSecCheck pass → pass', cloudRules.mapTextVerdict('pass', 0) === 'pass');
check('msgSecCheck review → manual', cloudRules.mapTextVerdict('review', 0) === 'manual');
check('msgSecCheck risky → risky', cloudRules.mapTextVerdict('risky', 0) === 'risky');
check('errcode 87014 → risky（老接口形态）', cloudRules.mapTextVerdict(undefined, 87014) === 'risky');
check('接口异常/未知 → manual（绝不默认放行）',
  cloudRules.mapTextVerdict(undefined, -1) === 'manual');
check('图片 errcode 0 → pass', cloudRules.mapImageVerdict(0) === 'pass');
check('图片 87014 → risky', cloudRules.mapImageVerdict(87014) === 'risky');
check('图片其它错误 → manual', cloudRules.mapImageVerdict(-1) === 'manual');

const c1 = cloudRules.combineVerdicts(['pass', 'manual']);
check('合并：任一 manual 即需要人工重点看',
  c1.manual === true && c1.risky === false && c1.allPass === false);
const c2 = cloudRules.combineVerdicts(['pass', 'risky']);
check('合并：任一 risky 即拦截', c2.risky === true);
check('合并：全 pass 才算机审通过', cloudRules.combineVerdicts(['pass', 'pass']).allPass === true);

// ─────────────────────────────────────────────── 8. 审核状态机 / 权限 / 限额
section('【8】审核状态机、权限与限额');

check('pending → approved 允许',
  cloudRules.nextReviewState('pending', 'approved').ok === true);
check('pending → rejected 允许',
  cloudRules.nextReviewState('pending', 'rejected').status === 'rejected');
check('approved → rejected（下架）允许',
  cloudRules.nextReviewState('approved', 'rejected').ok === true);
check('rejected → approved（纠正误判）允许',
  cloudRules.nextReviewState('rejected', 'approved').ok === true);
check('同状态重复审核被拒（幂等防抖）',
  cloudRules.nextReviewState('approved', 'approved').code === 'NO_CHANGE');
check('非法结论被拒',
  cloudRules.nextReviewState('pending', 'pending').ok === false);

check('users.role=admin 即管理员',
  cloudRules.isAdmin('o1', { role: 'admin' }, []) === true);
check('环境变量白名单里的 openid 是管理员',
  cloudRules.isAdmin('o2', { role: 'user' }, ['o2']) === true);
check('普通用户不是管理员',
  cloudRules.isAdmin('o3', { role: 'user' }, ['o2']) === false);
check('无 openid 一律不是管理员',
  cloudRules.isAdmin('', { role: 'admin' }, []) === false);
check('ADMIN_OPENIDS 支持逗号/分号/空格分隔',
  cloudRules.parseAdminList('a, b;c d').join() === 'a,b,c,d');

check('菜品通过前必须店铺已通过',
  cloudRules.canApproveDish('approved') === true
  && cloudRules.canApproveDish('pending') === false
  && cloudRules.canApproveDish('') === false);
check('限额：9 条未超，10 条超',
  cloudRules.rateLimitExceeded(9, 10) === false && cloudRules.rateLimitExceeded(10, 10) === true);

// ─────────────────────────────────────────────── 9. 审核入参校验
section('【9】审核入参校验');

check('通过不要求 reason',
  cloudValidate.validateReview({ collection: 'dishes', id: 'x', decision: 'approved' }).ok);
check('驳回必须写原因',
  cloudValidate.validateReview({ collection: 'dishes', id: 'x', decision: 'rejected', reason: '' }).ok === false);
check('驳回原因超 100 字被截断',
  cloudValidate.validateReview({
    collection: 'dishes', id: 'x', decision: 'rejected', reason: '原'.repeat(200),
  }).value.reason.length === 100);
check('审核对象只能是 shops/dishes',
  cloudValidate.validateReview({ collection: 'users', id: 'x', decision: 'approved' }).ok === false);
check('结论只能是 approved/rejected',
  cloudValidate.validateReview({ collection: 'shops', id: 'x', decision: 'pending' }).ok === false);

// ─────────────────────────────────────────────── 10. 状态文案
section('【10】状态文案与视图契约');

check('pending 文案是「待审核」', ugc.statusText('pending') === '待审核');
check('approved 文案是「已通过」', ugc.statusText('approved') === '已通过');
check('rejected 文案是「已驳回」', ugc.statusText('rejected') === '已驳回');
check('未知状态回落「待审核」', ugc.statusText('weird') === '待审核');
check('只有被驳回才建议重提', ugc.canResubmit('rejected') === true
  && ugc.canResubmit('pending') === false && ugc.canResubmit('approved') === false);
check('多选 toggle 不原地改数组', (() => {
  const src = ['a'];
  const next = ugc.toggle(src, 'b');
  return src.length === 1 && next.length === 2;
})());
check('摘要包含辣度与荤素',
  ugc.dishSummary({ is_spicy: '微辣', is_meat: '不限' }) === '微辣 · 荤素不限');

// ─────────────────────────────────────────────── 汇总
console.log('\n' + '='.repeat(64));
if (fail === 0) {
  console.log(`[通过] ${pass} 项 UGC 断言全部通过`);
  process.exit(0);
} else {
  console.log(`[失败] ${pass} 通过 / ${fail} 失败`);
  failures.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
