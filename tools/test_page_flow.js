#!/usr/bin/env node
/**
 * 推荐页流程模拟 —— mock 掉 wx / getApp / Page，把页面逻辑真跑一遍。
 *
 * 为什么需要它：静态检查只能告诉你语法对不对，抓不到
 *   「data.loading 初始为 true 导致首次加载被自己挡掉」这类运行时死锁，
 * 也抓不到「换一个之后已推集合没有累积」「吃了之后防腻没生效」。
 * 这些只有真跑一遍才能看见。
 *
 * 用法: node tools/test_page_flow.js
 * 退出码: 0 全通过 / 1 有失败
 */

const path = require('path');

const ROOT = path.join(__dirname, '..');
const fo = require(path.join(ROOT, 'miniprogram/utils/filter-options'));
const { loadMenu } = require(path.join(ROOT, 'tools/lib/menu-csv'));

// ─────────────────────────────────────────────── 冻结时钟
// 页面里的餐段是按当前小时推断的（<10 早 / 10–15 中 / 其余晚），断言又依赖
// 「候选数变少」「重辣档能出结果」这类按餐段过滤的行为。真按墙上时间跑，
// 凌晨跑测试就只剩早餐菜，全绿会变成随机红 —— 所以把「现在」钉死在中午 12:00。
const REAL_DATE = Date;
const FROZEN = new REAL_DATE(2026, 10, 4, 12, 0, 0).getTime();  // 2026-11-04 12:00
class FrozenDate extends REAL_DATE {
  constructor(...args) {
    if (args.length === 0) super(FROZEN);
    else super(...args);
  }
  static now() { return FROZEN; }
}
global.Date = FrozenDate;

// ─────────────────────────────────────────────── mock 环境
let storage = {};

global.wx = {
  getStorageSync: (k) => (k in storage ? storage[k] : ''),
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: (k) => { delete storage[k]; },
  showToast: () => {},
  showModal: () => {},
  navigateTo: () => {},
  navigateBack: () => {},
  stopPullDownRefresh: () => {},
  setClipboardData: () => {},
  getAppBaseInfo: () => ({ SDKVersion: '3.0.0' }),
  getDeviceInfo: () => ({ platform: 'devtools' }),
  getSystemInfoSync: () => ({ SDKVersion: '3.0.0', platform: 'devtools' }),
};

// 模拟"云开发未配置"——这是最常见的初始状态，也是最容易被忽略的路径
const globalData = {
  cloudReady: false,
  cloudError: '还没配置云开发环境 ID',
  db: null,
  collections: { dishes: 'dishes', tastes: 'tastes', records: 'records' },
};
global.getApp = () => ({ globalData });

// 采集 Page 定义
let pageDef = null;
global.Page = (def) => { pageDef = def; };
global.App = (def) => { global.__app = def; };
global.Component = () => {};

// ─────────────────────────────────────────────── 测试框架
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

/** 构造一个「可运行的页面实例」：把 Page 定义挂上 setData */
function makePage(pagePath) {
  pageDef = null;
  delete require.cache[require.resolve(pagePath)];
  require(pagePath);
  if (!pageDef) throw new Error('Page 未被调用: ' + pagePath);

  const inst = Object.assign({}, pageDef);
  inst.data = JSON.parse(JSON.stringify(pageDef.data || {}));
  inst.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return inst;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('='.repeat(64));
  console.log('推荐页流程模拟 · 云开发未配置（本地兜底路径）');
  console.log('='.repeat(64));

  // 预置一份口味档案（模拟用户已填过），走的是本地 Storage
  storage['taste_profile_v1'] = {
    likeTags: ['下饭', '家常'],
    avoidTags: [],
    allergens: [],
    avoidStaples: [],
    maxSpicy: 3,
    budget: 0,
    updatedAt: Date.now(),
  };

  // 本文件固定用 tools/fixtures/菜单测试集.csv（40 条）当菜品库：
  // data/菜单模板.csv 是真实在卖的菜，条数随生意增减，页面断言不能跟着抖。
  // 注入走 dishes.js 的「本地缓存」这一层（云端未配置时的第二条兜底），
  // 不绕过读取逻辑，测的还是真实加载链路。兜底最后一环（无缓存 → demo）在文末单测。
  const { CACHE_KEY } = require(path.join(ROOT, 'miniprogram/utils/dishes'));
  storage[CACHE_KEY] = {
    at: Date.now(),
    dishes: loadMenu(path.join(ROOT, 'tools/fixtures/菜单测试集.csv')),
  };

  // ─────────────────────────── 1. 首次加载
  section('【1】首次进入页面');

  const page = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  check('data.loading 初始为 true（先显示加载态）', page.data.loading === true);

  page.onLoad();
  // 等到异步跑完（菜品从预置的本地缓存读，很快）
  for (let i = 0; i < 40 && page.data.loading; i++) await wait(20);

  check('加载结束，loading 变 false', page.data.loading === false,
    `loading=${page.data.loading}`);
  check('首次加载没有被 loading 守卫挡掉（有结果）',
    page.data.main !== null, `main=${page.data.main && page.data.main.name}`);
  check('主推有菜名', page.data.main && typeof page.data.main.name === 'string',
    page.data.main && page.data.main.name);
  check('备选不超过 2 个', page.data.alts.length <= 2, String(page.data.alts.length));
  check('识别出已填过口味', page.data.hasProfile === true);
  check('数据来源如实显示为本地缓存（云端未配置）', page.data.source === 'cache',
    page.data.source + ' / ' + page.data.sourceText);
  check('餐段文案是人话（默认勾中|晚 → 「午餐、晚餐」）',
    page.data.mealText === '午餐、晚餐', String(page.data.mealText));
  check('候选总数 > 0', page.data.total > 0, String(page.data.total));

  // ─────────────────────────── 2. 换一个
  section('【2】换一个');

  const firstMain = page.data.main.id;
  const firstIds = [page.data.main.id]
    .concat(page.data.alts.map((a) => a.id))
    .concat(page.data.others.map((a) => a.id));

  page.onShuffle();
  await wait(50);

  check('换一个之后仍有主推', page.data.main !== null);
  check('换一个不重复上一轮的主推（excludeIds 生效）',
    page.data.main.id !== firstMain, `之前 ${firstMain} → 现在 ${page.data.main.id}`);
  check('已推集合在累积', page.shownIds.length >= firstIds.length,
    `${page.shownIds.length} 个`);

  // 连换 5 次，确认不会崩、也不会越换越空
  let shuffleOk = true;
  for (let i = 0; i < 5; i++) {
    page.onShuffle();
    await wait(20);
    if (!page.data.main) { shuffleOk = false; break; }
  }
  check('连续换 5 次都有结果（候选池耗尽时会重置）', shuffleOk,
    `第 ${page.shownIds.length} 次后 main=${page.data.main && page.data.main.name}`);

  // ─────────────────────────── 3. 吃了 → 防腻
  section('【3】「就吃这个」写入记录并影响下轮');

  const beforeEat = page.data.main;
  const beforeIds = [page.data.main.id, ...page.data.alts.map((a) => a.id)];

  await page.onEat();
  await wait(30);

  check('吃过之后记录已落盘', Array.isArray(storage['eat_records_v1'])
    && storage['eat_records_v1'].length > 0,
  `记录条数 ${(storage['eat_records_v1'] || []).length}`);
  check('记录里是刚吃的那道菜', storage['eat_records_v1'][0].dishId === beforeEat.id,
    storage['eat_records_v1'][0].dishId);
  check('记录带本地自然日 dateKey',
    /^\d{4}-\d{2}-\d{2}$/.test(storage['eat_records_v1'][0].dateKey),
    storage['eat_records_v1'][0].dateKey);
  check('吃完自动换了一个', page.data.main && page.data.main.id !== beforeEat.id,
    `吃过 ${beforeEat.id} → 现在 ${page.data.main && page.data.main.id}`);
  check('刚吃过的菜没有再出现在备选里',
    page.data.alts.every((a) => a.id !== beforeEat.id),
    page.data.alts.map((a) => a.id).join(','));
  check('内存里的 recent 已更新', page.recent.some((r) => r.dishId === beforeEat.id));

  // ─────────────────────────── 4. 重开页面时防腻仍生效
  section('【4】重新打开页面，防腻依然生效');

  const page2 = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  page2.onLoad();
  for (let i = 0; i < 40 && page2.data.loading; i++) await wait(20);

  check('重开后读到本地记录', page2.recent.length > 0, `${page2.recent.length} 条`);
  check('重开后主推不是刚吃过的那道',
    page2.data.main && page2.data.main.id !== beforeEat.id,
    `刚吃 ${beforeEat.id}，重开推 ${page2.data.main && page2.data.main.id}`);

  // ─────────────────────────── 5. 反馈
  section('【5】👍/👎 反馈');

  const fbDish = page2.data.main;
  await page2.onFeedback({ currentTarget: { dataset: { fb: 'down' } } });
  await wait(20);

  check('反馈写入本机记录',
    (storage['eat_records_v1'] || []).some((r) => r.feedback === 'down'),
    '没找到 feedback=down 的记录');
  check('页面状态记下了反馈', page2.data.eatenFeedback === 'down',
    page2.data.eatenFeedback);

  // ─────────────────────────── 6. 折叠区
  section('【6】折叠区与空态');

  check('折叠区默认收起', page2.data.showOthers === false);
  page2.onToggleOthers();
  check('点一下展开', page2.data.showOthers === true);
  page2.onToggleOthers();
  check('再点一下收起', page2.data.showOthers === false);

  // ─────────────────────────── 7. 全忌口 → 空态
  section('【7】候选池全灭时的空态（不能白屏）');

  // 所有 8 种过敏原全选，且把兜底数据全换成含花生
  storage['taste_profile_v1'] = {
    likeTags: [], avoidTags: [],
    allergens: ['花生', '鸡蛋', '奶', '麸质', '大豆', '鱼', '虾', '坚果'],
    avoidStaples: [], maxSpicy: 3, budget: 0, updatedAt: Date.now(),
  };

  const page3 = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  // 直接注入一份"全部含花生"的菜品库，模拟全灭
  page3.onLoad();
  for (let i = 0; i < 40 && page3.data.loading; i++) await wait(20);

  // 真实数据里有 22 道 allergens=无，所以这里应该还有结果 —— 要断言的是「不会崩」
  check('全选过敏原时页面仍有结果或给出空态提示（不会崩）',
    page3.data.main !== null || page3.data.emptyMsg !== '',
    `main=${page3.data.main && page3.data.main.name} empty=${page3.data.emptyMsg}`);
  check('结果里不含用户忌口的过敏原',
    [page3.data.main, ...page3.data.alts].filter(Boolean).every((d) => {
      const all = ['花生', '鸡蛋', '奶', '麸质', '大豆', '鱼', '虾', '坚果'];
      const raw = (d.name && page3.dishes.find((x) => x.id === d.id)) || {};
      return !String(raw.allergens || '').split('|').some((a) => all.includes(a.trim()));
    }), [page3.data.main, ...page3.data.alts].filter(Boolean).map((d) => d.name).join(','));

  // ─────────────────────────── 8. 无口味档案
  section('【8】没填口味也能出结果（冷启动）');

  delete storage['taste_profile_v1'];
  const page4 = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  page4.onLoad();
  for (let i = 0; i < 40 && page4.data.loading; i++) await wait(20);

  check('无档案时仍能出推荐', page4.data.main !== null, page4.data.emptyMsg);
  check('无档案时 hasProfile=false（会提示去填）', page4.data.hasProfile === false);

  // ─────────────────────────── 9. 本次筛选
  section('【9】本次筛选（第 5 模块）：只影响这一次，且筛空时如实说');

  const pFilter = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  pFilter.onLoad();
  for (let i = 0; i < 40 && pFilter.data.loading; i++) await wait(20);

  check('筛选面板默认收起', pFilter.data.filterOpen === false);
  check('默认没有生效中的筛选', pFilter.data.narrowed === false);
  check('筛选视图数组已构建（面板展开才有内容）',
    Array.isArray(pFilter.data.filterGroups) && pFilter.data.filterGroups.length === 3,
    `实际 ${pFilter.data.filterGroups && pFilter.data.filterGroups.length} 组 `
    + `（预算/辣度/荤素）`);
  check('楼层与热量都已从筛选面板移除',
    pFilter.data.filterGroups.every((g) => g.key !== 'floor' && g.key !== 'maxCalories')
    && pFilter.data.floorOpts === undefined
    && pFilter.data.caloriesOpts === undefined,
    JSON.stringify(pFilter.data.filterGroups.map((g) => g.key)));
  check('风味选项非空（回答"想吃什么味道"）',
    Array.isArray(pFilter.data.flavorOpts) && pFilter.data.flavorOpts.length > 0,
    String(pFilter.data.flavorOpts && pFilter.data.flavorOpts.length));
  check('吃法选项非空（回答"想怎么吃"）',
    Array.isArray(pFilter.data.eatOpts) && pFilter.data.eatOpts.length > 0,
    String(pFilter.data.eatOpts && pFilter.data.eatOpts.length));
  check('预算组默认选中「不限」',
    pFilter.data.filterGroups[0].picked.b0 === true,
    JSON.stringify(pFilter.data.filterGroups[0].picked));

  pFilter.onToggleFilter();
  check('点一下展开筛选面板', pFilter.data.filterOpen === true);

  // 选 10 元预算
  const beforeTotal = pFilter.data.kept;
  pFilter.onPickFilter({ currentTarget: { dataset: { field: 'budget', value: '10' } } });
  await wait(20);

  check('选 10 元后生效', pFilter.data.narrowed === true);
  check('结果价格都不超过 10',
    [pFilter.data.main, ...pFilter.data.alts].filter(Boolean)
      .every((d) => Number(d.price) <= 10),
    [pFilter.data.main, ...pFilter.data.alts].filter(Boolean).map((d) => d.price).join(','));
  check('候选数变少（说明真的筛了）', pFilter.data.kept < beforeTotal,
    `${beforeTotal} → ${pFilter.data.kept}`);
  check('摘要显示为 ¥10以内', pFilter.data.filterSummary.includes('¥10'),
    pFilter.data.filterSummary);
  check('预算组选中态已更新为 10 元',
    pFilter.data.filterGroups[0].picked.b10 === true,
    JSON.stringify(pFilter.data.filterGroups[0].picked));

  // 「不限」辣度的 0 值陷阱
  pFilter.onPickFilter({ currentTarget: { dataset: { field: 'maxSpicy', value: '' } } });
  await wait(20);
  check('辣度选「不限」不会被当成「不辣」',
    pFilter.data.narrow.maxSpicy === null,
    JSON.stringify(pFilter.data.narrow.maxSpicy));

  pFilter.onPickFilter({ currentTarget: { dataset: { field: 'maxSpicy', value: '0' } } });
  await wait(20);
  check('辣度选「不辣」(值 0) 能正确生效',
    pFilter.data.narrow.maxSpicy === 0,
    JSON.stringify(pFilter.data.narrow.maxSpicy));
  check('选不辣后结果都不辣',
    [pFilter.data.main, ...pFilter.data.alts].filter(Boolean)
      .every((d) => Number(d.spicy) === 0),
    [pFilter.data.main, ...pFilter.data.alts].filter(Boolean).map((d) => d.spicy).join(','));

  // 荤素
  pFilter.onPickFilter({ currentTarget: { dataset: { field: 'meat', value: '素' } } });
  await wait(20);
  check('选「素」后不出现纯荤菜',
    [pFilter.data.main, ...pFilter.data.alts].filter(Boolean)
      .every((d) => d.meat === '素' || d.meat === '荤素'),
    [pFilter.data.main, ...pFilter.data.alts].filter(Boolean).map((d) => d.meat).join(','));

  // 主食多选
  pFilter.onToggleStaple({ currentTarget: { dataset: { value: '面' } } });
  await wait(20);
  check('勾「不吃面」后不出现面',
    [pFilter.data.main, ...pFilter.data.alts].filter(Boolean)
      .every((d) => d.staple !== '面'),
    [pFilter.data.main, ...pFilter.data.alts].filter(Boolean).map((d) => d.staple).join(','));
  check('主食选中态已记录', pFilter.data.staplePicked['面'] === true,
    JSON.stringify(pFilter.data.staplePicked));

  // 换一个在筛选条件下仍要遵守条件
  const filteredIds = [pFilter.data.main.id].concat(pFilter.data.alts.map((a) => a.id));
  pFilter.onShuffle();
  await wait(20);
  check('筛选条件下换一个仍有结果或如实筛空',
    pFilter.data.main !== null || pFilter.data.emptyMsg !== '');
  if (pFilter.data.main) {
    check('换出来的菜仍满足筛选条件（预算/荤素/主食）',
      Number(pFilter.data.main.price) <= 10
      && (pFilter.data.main.meat === '素' || pFilter.data.main.meat === '荤素')
      && pFilter.data.main.staple !== '面',
      `${pFilter.data.main.name} ¥${pFilter.data.main.price} ${pFilter.data.main.meat} ${pFilter.data.main.staple}`);
  }

  // ---- 核心：极端条件筛空 → 如实报告 + 主按钮变成"清除筛选" ----
  pFilter.onClearFilter();
  await wait(20);
  check('清除筛选后回到未筛选状态', pFilter.data.narrowed === false);
  check('清除后摘要为空', pFilter.data.filterSummary === '');
  check('清除后候选数恢复', pFilter.data.kept > 0, String(pFilter.data.kept));

  // 1 元预算必然筛空
  pFilter.onPickFilter({ currentTarget: { dataset: { field: 'budget', value: '8' } } });
  pFilter.onPickFilter({ currentTarget: { dataset: { field: 'meat', value: '荤' } } });
  await wait(30);

  // 8 元 + 荤 在真实菜单里可能还有菜，所以这里断言的是"要么有结果且全满足，要么如实筛空"
  if (pFilter.data.main) {
    check('8元+荤：结果全部同时满足',
      [pFilter.data.main, ...pFilter.data.alts].filter(Boolean)
        .every((d) => Number(d.price) <= 8 && (d.meat === '荤' || d.meat === '荤素')),
      [pFilter.data.main, ...pFilter.data.alts].filter(Boolean)
        .map((d) => `${d.name}${d.price}${d.meat}`).join(','));
  } else {
    check('8元+荤 筛空时给出可执行提示',
      pFilter.data.emptyMsg.includes('清除筛选'), pFilter.data.emptyMsg);
  }

  // 极端到必然为空：2 元 + 荤
  pFilter.onClearFilter();
  pFilter.onPickFilter({ currentTarget: { dataset: { field: 'budget', value: '8' } } });
  await wait(20);
  // 直接把 narrow 改成 1 元，验证「筛空不放松」
  pFilter.setData({
    narrow: Object.assign({}, pFilter.data.narrow, { budget: 1 }),
  });
  pFilter.compute([]);
  await wait(20);
  check('1 元预算：不偷偷放宽预算给结果',
    pFilter.data.main === null,
    `main=${pFilter.data.main && pFilter.data.main.name} kept=${pFilter.data.kept}`);
  check('1 元预算：给出空态提示', pFilter.data.emptyMsg !== '', pFilter.data.emptyMsg);
  check('1 元预算：提示指向清除筛选',
    pFilter.data.emptyMsg.includes('清除筛选'), pFilter.data.emptyMsg);

  pFilter.onClearFilter();
  await wait(20);
  check('空态后一键清除能恢复结果',
    pFilter.data.narrowed === false && pFilter.data.kept > 0,
    `narrowed=${pFilter.data.narrowed} kept=${pFilter.data.kept}`);

  // ─────────────────────────── 10. 集合缺失的识别（管理员页）
  section('【10】管理员页：集合缺失识别（真实报错格式）');

  // 这是真踩过的坑：正则写 /not exists/，云端报的是 "not exist"（无 s），
  // 一字之差导致判成"读取失败"，页面就不显示「一键创建集合」按钮了。
  const admPage = makePage(path.join(ROOT, 'miniprogram/pages/admin/admin.js'));

  // 让 count() 抛真实的新格式错误
  globalData.cloudReady = true;
  globalData.db = {
    collection: () => ({
      count: async () => {
        const e = new Error('dishes([ResourceNotFound] Db or Table not exist: dishes. '
          + 'Please check your request, but if the problem cannot be solved, contact us.');
        e.errMsg = e.message;
        throw e;
      },
    }),
  };
  globalData.envPlaceholder = false;
  globalData.envId = 'PUT_YOUR_ENV_ID_HERE';

  admPage.onLoad();
  for (let i = 0; i < 40 && admPage.data.checking; i++) await wait(20);

  const collectionsCheck = admPage.data.checks.find((c) => c.key === 'collections');
  check('新格式报错被识别为「集合缺失」而非「读取失败」',
    collectionsCheck && collectionsCheck.detail.includes('缺失'),
    collectionsCheck && collectionsCheck.detail.slice(0, 60));
  check('缺失时出现「一键创建集合」按钮', admPage.data.needInitDb === true,
    String(admPage.data.needInitDb));

  // 集合都存在时不显示那个按钮
  globalData.db = {
    collection: () => ({ count: async () => ({ total: 40 }) }),
  };
  const admPage2 = makePage(path.join(ROOT, 'miniprogram/pages/admin/admin.js'));
  admPage2.onLoad();
  for (let i = 0; i < 40 && admPage2.data.checking; i++) await wait(20);
  check('集合都存在时不显示「一键创建」按钮',
    admPage2.data.needInitDb === false, String(admPage2.data.needInitDb));

  // 环境行的三种状态
  check('已配好时环境行显示真实 envId',
    admPage2.data.envId === 'PUT_YOUR_ENV_ID_HERE'
    && admPage2.data.envState === 'ok',
    `${admPage2.data.envState} / ${admPage2.data.envId}`);

  globalData.envPlaceholder = true;
  globalData.envId = 'PUT_YOUR_ENV_ID_HERE';
  globalData.cloudReady = false;
  const admPage3 = makePage(path.join(ROOT, 'miniprogram/pages/admin/admin.js'));
  admPage3.onLoad();
  for (let i = 0; i < 40 && admPage3.data.checking; i++) await wait(20);
  check('占位符时环境行是提示语而不是「已初始化」',
    admPage3.data.envState === 'placeholder'
    && admPage3.data.envId.includes('config/cloud.js'),
    `${admPage3.data.envState} / ${admPage3.data.envId}`);

  // 换完菜单、小程序还推旧菜 —— 这是最常被问到的一类困惑。
  // 管理员页必须能自己回答「推荐页现在读的到底是哪一份」，并且能一键清缓存。
  section('【10.5】管理员页：菜品来源 + 清空本地菜单缓存');
  const savedCache = storage[CACHE_KEY];
  const dishesRepo = require(path.join(ROOT, 'miniprogram/utils/dishes'));
  dishesRepo.clearCache();          // 清掉会话内存缓存，逼读取链走「本地缓存」这一环
  storage[CACHE_KEY] = savedCache;  // clearCache 会顺手删 storage，这里放回去
  globalData.cloudReady = false;    // 云开发没配好 = 读缓存/兜底的场景
  globalData.db = null;

  const admSrc = makePage(path.join(ROOT, 'miniprogram/pages/admin/admin.js'));
  admSrc.onLoad();
  for (let i = 0; i < 40 && !admSrc.data.dishSourceText; i++) await wait(20);
  check('管理员页显示推荐页实际读到的来源与条数（此处为本地缓存）',
    admSrc.data.dishSource === 'cache'
    && admSrc.data.dishLoaded === savedCache.dishes.length
    && admSrc.data.dishSourceText.includes('本地缓存'),
    `${admSrc.data.dishSource} / ${admSrc.data.dishLoaded} / ${admSrc.data.dishSourceText}`);

  await admSrc.onClearDishCache();
  check('清空本地缓存后回落到内置数据（随代码发布、与 CSV 同步的那份）',
    admSrc.data.dishSource === 'demo'
    && admSrc.data.dishLoaded === require(path.join(ROOT, 'miniprogram/utils/demo-dishes')).length,
    `${admSrc.data.dishSource} / ${admSrc.data.dishLoaded}`);

  // 缓存放回去：后面的推荐页断言还要靠这 40 条测试集。
  // 顺序不能反：clearCache() 会连 storage 一起删，先清再写回。
  dishesRepo.clearCache();
  storage[CACHE_KEY] = savedCache;

  // 过期缓存不能再被当成有效菜单：否则云端一旦读不到，这台机器会永远显示
  // 上次那份旧菜单 —— 换完菜单怎么看都是旧的（这就是本次报障的根因之一）。
  dishesRepo.clearCache();
  storage[CACHE_KEY] = { at: Date.now() - 31 * 60 * 1000, dishes: savedCache.dishes };
  const expired = await dishesRepo.loadDishes();
  check('过期（>30 分钟）的本地缓存被丢弃，回落到内置数据',
    expired.source === 'demo', `${expired.source} / ${expired.count}`);

  dishesRepo.clearCache();
  storage[CACHE_KEY] = savedCache;

  // ────────────────── 11. 首页精简 + 动效切换 ──────────────────
  section('【11】首页精简（用户入口）与动效切换');

  const home = makePage(path.join(ROOT, 'miniprogram/pages/index/index.js'));
  home.onLoad();

  check('首页不再带任何自检字段（环境/自检/数据量已迁走）',
    home.data.checks === undefined
    && home.data.envId === undefined
    && home.data.dishCount === undefined
    && home.data.needInitDb === undefined,
    JSON.stringify(Object.keys(home.data)));
  check('首页不再有前置口味设置入口（第 7 模块取消）',
    home.data.hasProfile === undefined && typeof home.onGoTaste !== 'function',
    JSON.stringify(Object.keys(home.data)));
  check('首页有餐段问候语且非空',
    typeof home.data.greeting === 'string' && home.data.greeting.length > 0,
    String(home.data.greeting));
  check('首页保留了主 CTA（进筛选页）与管理员入口',
    typeof home.onGoPick === 'function' && typeof home.onGoAdmin === 'function');
  check('管理员入口跳转到 admin 页', (() => {
    let url = '';
    const orig = global.wx.navigateTo;
    global.wx.navigateTo = (o) => { url = o.url; };
    home.onGoAdmin();
    global.wx.navigateTo = orig;
    return url === '/pages/admin/admin';
  })(), '应跳 /pages/admin/admin');
  check('主 CTA 跳转到筛选标签页 pick', (() => {
    let url = '';
    const orig = global.wx.navigateTo;
    global.wx.navigateTo = (o) => { url = o.url; };
    home.onGoPick();
    global.wx.navigateTo = orig;
    return url === '/pages/pick/pick';
  })(), '应跳 /pages/pick/pick');

  // 动效：推荐页 compute() 每次出结果交替 swapClass，保证动画能重播
  const pAnim = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  pAnim.onLoad();
  for (let i = 0; i < 40 && pAnim.data.loading; i++) await wait(20);
  const swap0 = pAnim.data.swapClass;
  pAnim.onShuffle();
  await wait(20);
  check('推荐页有 swapClass 且换一个后交替（动画可重播）',
    (swap0 === 'swap-a' || swap0 === 'swap-b') && pAnim.data.swapClass !== swap0,
    `${swap0} → ${pAnim.data.swapClass}`);

  // 动效：推荐页 compute() 每次出结果交替 swapClass，保证动画能重播（已足够覆盖
  // 「切题交替动画」这一设计；口味页 taste 已下架，不再单独测它）

  // ────────────────── 12. 筛选标签页 pick + 单一真源 + URL 参数链路 ──────────────────
  section('【12】筛选标签页（新第二页）与条件传递');

  const pick = makePage(path.join(ROOT, 'miniprogram/pages/pick/pick.js'));
  pick.onLoad();

  // 逐步推进形态（2026-11-14 改版）：一屏一种 tag
  check('逐步形态：初始停在第 1 组（哪一餐），data.groups 仍是完整 8 组',
    pick.data.step === 0 && pick.data.done === false
    && Array.isArray(pick.data.groups) && pick.data.groups.length === 8
    && pick.data.current && pick.data.current.key === 'meals',
    `step=${pick.data.step} current=${pick.data.current && pick.data.current.key}`);
  check('逐步形态：进度条按组推进（第 1 组 = 1/8）',
    pick.data.meterPct === Math.round(1 / 8 * 100),
    String(pick.data.meterPct));
  check('pick 页初始 2 项（默认勾 午餐+晚餐，所见即所选）',
    pick.data.pickedCount === 2 && pick.data.meterPct > 0,
    `${pick.data.pickedCount} / ${pick.data.meterPct}%`);
  check('8 组 key 与单一真源一致（餐段/预算/辣度/荤素/主食/风味/吃法/距离）',
    pick.data.groups.map((g) => g.key).join(',')
      === 'meals,budget,maxSpicy,meat,avoidStaples,flavors,eats,locations',
    pick.data.groups.map((g) => g.key).join(','));
  check('餐段组默认勾「午餐+晚餐」（2026-11-13 本人指定）',
    (() => {
      const g = pick.data.groups.find((x) => x.key === 'meals');
      return g.opts.find((o) => o.value === '中').picked === true
        && g.opts.find((o) => o.value === '晚').picked === true
        && g.opts.find((o) => o.value === '早').picked === false;
    })(), JSON.stringify(pick.narrow.meals));
  // 距离组（2026-11-19 新增）：三档都在，默认全不勾 = 不限距离
  const locGroup = pick.data.groups.find((g) => g.key === 'locations');
  check('距离组（在哪个片区）含 食堂/堕落街/校外 三档',
    locGroup && ['食堂', '堕落街', '校外'].every((v) =>
      locGroup.opts.some((o) => o.value === v)),
    JSON.stringify(locGroup && locGroup.opts.map((o) => o.value)));
  check('距离组默认全不勾（不限距离）', pick.narrow.locations.length === 0,
    JSON.stringify(pick.narrow.locations));

  // 多选：点完停在原地，由「下一题」推进
  pick.onPick({ currentTarget: { dataset: { field: 'meals', type: 'multi', value: '早' } } });
  check('多选点完不自动跳题（停在同组继续勾）',
    pick.data.step === 0 && pick.data.current.key === 'meals'
    && pick.data.pickedCount === 3,
    `step=${pick.data.step} count=${pick.data.pickedCount}`);
  check('多选勾选不重播整卡动画（swapClass 不变，2026-11-14 卡题 bug 回归断言）',
    pick.data.swapClass === 'swap-a',
    pick.data.swapClass);
  pick.onPick({ currentTarget: { dataset: { field: 'meals', type: 'multi', value: '早' } } });
  check('再点一次取消勾选（恢复默认中|晚）',
    pick.data.pickedCount === 2 && pick.narrow.meals.join() === '中,晚',
    JSON.stringify(pick.narrow.meals));
  pick.onNext();
  check('切题时才交替动画类（swapClass 交替）',
    pick.data.swapClass === 'swap-b' && pick.data.step === 1,
    `${pick.data.swapClass} / step=${pick.data.step}`);
  check('「下一题」推进到第 2 组（预算）',
    pick.data.step === 1 && pick.data.current.key === 'budget',
    `step=${pick.data.step} current=${pick.data.current.key}`);

  // 单选：点了自动进下一组（单选语义下无需再按「下一题」）
  const stepBeforeAuto = pick.data.step;
  pick.onPick({ currentTarget: { dataset: { field: 'budget', type: 'single', value: '10' } } });
  check('单选点了自动进下一题',
    pick.data.step === stepBeforeAuto + 1 && pick.data.current.key === 'maxSpicy',
    `step=${pick.data.step} current=${pick.data.current.key}`);
  check('pick 选预算 10 元后计数与摘要更新',
    pick.data.pickedCount === 3
    && pick.narrow.budget === 10
    && pick.data.summary.includes('¥10'),
    `${pick.data.pickedCount} / ${pick.data.summary}`);
  check('pick 组视图里预算 10 元被标记选中',
    pick.data.groups.find((g) => g.key === 'budget').opts
      .find((o) => o.value === '10').picked === true);
  check('「上一题」能回到预算组修改',
    (pick.onPrev(), pick.data.step === 1 && pick.data.current.key === 'budget'));
  pick.onNext();

  // 预算档扩到高价档：菜单早有 38 元套餐、69 元自助、100 元烧烤，只有 20 封顶时点不到
  const budgetValues = pick.data.groups.find((g) => g.key === 'budget').opts
    .map((o) => Number(o.value));
  check('预算档含 25 / 30 / 40 / 70 / 100 元高价档',
    [25, 30, 40, 70, 100].every((v) => budgetValues.includes(v)),
    budgetValues.join(','));
  // 注意逐步形态下单选点了会自动跳题，回预算组再改
  pick.onPrev();
  pick.onPick({ currentTarget: { dataset: { field: 'budget', type: 'single', value: '100' } } });
  check('选 100 元档后预算生效且摘要同步',
    pick.narrow.budget === 100 && pick.data.summary.includes('¥100'),
    `${pick.narrow.budget} / ${pick.data.summary}`);
  pick.onPrev();
  pick.onPick({ currentTarget: { dataset: { field: 'budget', type: 'single', value: '10' } } });
  pick.onPrev();   // 回 maxSpicy 组（上面单选自动推进过一次）

  // 新标签组：小吃 / 甜点 / 奶茶 / 烤肉（2026-11-13 新增的场景标签，须真的出现在面板上）
  const eatLabels = pick.data.groups.find((g) => g.key === 'eats').opts.map((o) => o.label);
  check('吃法组含 小吃/甜点/奶茶/烤肉 四个新标签',
    ['小吃', '甜点', '奶茶', '烤肉'].every((t) => eatLabels.includes(t)),
    eatLabels.join(','));

  // 新增：辣度「重辣」这一档（值 3，与数据模型/引擎一致）
  const spicyGroup = pick.data.groups.find((g) => g.key === 'maxSpicy');
  check('辣度组含「重辣」选项（值 3）',
    spicyGroup.opts.some((o) => o.value === '3' && o.label === '重辣'),
    spicyGroup.opts.map((o) => `${o.value}:${o.label}`).join(','));
  pick.onPick({ currentTarget: { dataset: { field: 'maxSpicy', type: 'single', value: '3' } } });
  check('pick 选「重辣」后 maxSpicy=3 且摘要显示重辣',
    pick.narrow.maxSpicy === 3 && pick.data.summary.includes('重辣'),
    `${pick.narrow.maxSpicy} / ${pick.data.summary}`);
  check('pick 辣度组「重辣」被标记选中',
    pick.data.groups.find((g) => g.key === 'maxSpicy').opts
      .find((o) => o.value === '3').picked === true);
  // 单一真源：推荐页的 spicyOpts 也同步带上重辣
  const pSpicySync = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  check('推荐页 spicyOpts 同步带上「重辣」（单一真源生效）',
    pSpicySync.data.spicyOpts.some((o) => o.value === 3 && o.label === '重辣'),
    pSpicySync.data.spicyOpts.map((o) => `${o.value}:${o.label}`).join(','));
  // 单选自动推进后回辣度组，改选「不限」—— 点过就是点过，这组仍算显式已选
  pick.onPrev();
  pick.onPick({ currentTarget: { dataset: { field: 'maxSpicy', type: 'single', value: '' } } });
  check('明确点「不限」也计为已选（0 项已选 bug 的回归断言）',
    pick.data.pickedCount >= 2 && pick.data.hasAny === true
    && pick.data.summary.includes('辣度不限'),
    `${pick.data.pickedCount} / ${pick.data.summary}`);

  // 回餐段组：勾餐段不崩（2026-11-14 报障回归断言：buildSummary 引用了不存在的
  // mealLabel，用户一点「哪一餐」整个 pick 页 JS 抛异常，推荐链路全断）
  pick.onJump({ currentTarget: { dataset: { index: '0' } } });
  check('进度点直达第 1 组（餐段）',
    pick.data.step === 0 && pick.data.current.key === 'meals',
    `step=${pick.data.step}`);
  pick.onPick({ currentTarget: { dataset: { field: 'meals', type: 'multi', value: '早' } } });
  check('勾「早餐」后摘要出现且不抛异常',
    pick.data.summary.includes('早餐') && pick.narrow.meals.includes('早'),
    JSON.stringify(pick.data.summary));
  // 依次取消中/晚/早 → 全不勾 → 摘要显示「全时段」
  pick.onPick({ currentTarget: { dataset: { field: 'meals', type: 'multi', value: '中' } } });
  pick.onPick({ currentTarget: { dataset: { field: 'meals', type: 'multi', value: '晚' } } });
  pick.onPick({ currentTarget: { dataset: { field: 'meals', type: 'multi', value: '早' } } });
  check('三餐全取消后摘要显示「全时段」且 meals 清空',
    pick.data.summary.includes('全时段') && pick.narrow.meals.length === 0,
    JSON.stringify(pick.data.summary));

  // 恢复默认餐段，再勾风味/吃法/主食
  pick.onPick({ currentTarget: { dataset: { field: 'meals', type: 'multi', value: '中' } } });
  pick.onPick({ currentTarget: { dataset: { field: 'meals', type: 'multi', value: '晚' } } });
  pick.onPick({ currentTarget: { dataset: { field: 'flavors', type: 'multi', value: '家常' } } });
  pick.onPick({ currentTarget: { dataset: { field: 'eats', type: 'multi', value: '解馋' } } });
  pick.onPick({ currentTarget: { dataset: { field: 'avoidStaples', type: 'multi', value: '面' } } });
  check('pick 多选累积到 7 项（餐段2 + 预算10 + 辣度不限 + 三个多选）',
    pick.data.pickedCount === 7
    && pick.narrow.meals.join() === '中,晚'
    && pick.narrow.flavors.includes('家常')
    && pick.narrow.eats.includes('解馋')
    && pick.narrow.avoidStaples.includes('面'),
    String(pick.data.pickedCount));
  check('摘要用面板说法「管饱」等（这里应含家常/解馋/不吃面）',
    pick.data.summary.includes('家常') && pick.data.summary.includes('解馋'),
    pick.data.summary);

  // 万能牌「都可以吃」（2026-11-14 新增）：排他选项，勾它清掉「不吃 xx」，摘要单独成句
  pick.onPick({ currentTarget: { dataset: { field: 'avoidStaples', type: 'multi', value: '都可以吃' } } });
  check('勾「都可以吃」后主食黑名单只剩万能牌（排他语义）',
    pick.narrow.avoidStaples.join() === '都可以吃'
    && pick.data.summary.includes('主食都可以吃'),
    `${JSON.stringify(pick.narrow.avoidStaples)} / ${pick.data.summary}`);

  // 清除
  pick.onClear();
  check('pick 清除后回到默认 2 项（餐段默认勾选中晚）',
    pick.data.pickedCount === 2 && !pick.data.hasAny,
    String(pick.data.pickedCount));

  // 序列化 → 推荐页反序列化：整条链路
  const narrowToPass = fo.normalizeNarrow({
    budget: 10, maxSpicy: 0, meat: '素',
    avoidStaples: ['面'], flavors: ['家常'], eats: ['解馋'],
  });
  const q = fo.serialize(narrowToPass);
  const back = fo.deserialize(q);
  check('serialize/deserialize 往返无损',
    back.budget === 10 && back.maxSpicy === 0 && back.meat === '素'
    && back.avoidStaples.join() === '面' && back.flavors.join() === '家常'
    && back.eats.join() === '解馋', JSON.stringify(back));

  // 「明确选过不限」的整链路：pick 点三个不限 → URL 带 all=1 → 推荐页认成"已筛选"。
  // 这是用户报障的回归断言：以前点「不限」和没点在 narrow 上无法区分，
  // 顶部永远显示 0 项已选，推荐页也当成没筛。
  const pickAll = makePage(path.join(ROOT, 'miniprogram/pages/pick/pick.js'));
  pickAll.onLoad();
  ['budget', 'maxSpicy', 'meat'].forEach((f) => {
    pickAll.onPick({ currentTarget: { dataset: { field: f, type: 'single', value: '' } } });
  });
  check('pick 点满三个「不限」后计数为 5（餐段2 + 显式不限3）且摘要可见',
    pickAll.data.pickedCount === 5 && pickAll.data.hasAny === true
    && pickAll.data.summary.includes('预算不限') && pickAll.data.summary.includes('荤素不限'),
    `${pickAll.data.pickedCount} / ${pickAll.data.summary}`);
  let allUrl = '';
  const origNavAll = global.wx.navigateTo;
  global.wx.navigateTo = (o) => { allUrl = o.url; };
  pickAll.onGoRecommend();
  global.wx.navigateTo = origNavAll;
  const allParams = {};
  allUrl.split('?')[1].split('&').forEach((kv) => {
    const [k, v] = kv.split('=');
    allParams[k] = v;
  });
  check('跳推荐页的 URL 带 all=1 标记',
    allParams.all === '1' && allUrl.includes('narrow='), allUrl.slice(0, 80));
  const recAll = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  recAll.bootstrap = async function () {};
  recAll.onLoad({ narrow: allParams.narrow, all: allParams.all });
  check('推荐页把「明确选过不限」当成已筛选并显示摘要',
    recAll.data.narrowed === true
    && recAll.data.filterSummary.includes('预算不限')
    && recAll.data.filterSummary.includes('荤素不限'),
    `${recAll.data.narrowed} / ${recAll.data.filterSummary}`);
  const recPlain = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  recPlain.bootstrap = async function () {};
  recPlain.onLoad();
  check('旧入口（无 all 标记）仍是未筛选，行为不变',
    recPlain.data.narrowed === false && recPlain.data.filterSummary === '',
    `${recPlain.data.narrowed} / ${JSON.stringify(recPlain.data.filterSummary)}`);
  check('deserialize 坏参数不抛异常、回落默认', (() => {
    // 这条断言测的就是「报错也要兜住」，临时静音它打印的 warn，避免测试输出噪音
    const origWarn = console.warn;
    console.warn = () => {};
    let d;
    try { d = fo.deserialize('not-json'); } finally { console.warn = origWarn; }
    return d.budget === 0 && d.maxSpicy === null;
  })());

  // pick 主按钮把条件带进 URL
  pick.onPick({ currentTarget: { dataset: { field: 'budget', type: 'single', value: '10' } } });
  let pickUrl = '';
  const origNav = global.wx.navigateTo;
  global.wx.navigateTo = (o) => { pickUrl = o.url; };
  pick.onGoRecommend();
  global.wx.navigateTo = origNav;
  check('pick 主按钮跳推荐页且 URL 带 narrow 参数',
    pickUrl.startsWith('/pages/recommend/recommend?narrow='), pickUrl.slice(0, 60));

  // 推荐页 onLoad(options) 能接收并回填条件
  const pRecv = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  const passed = fo.serialize(narrowToPass);
  pRecv.onLoad({ narrow: passed });
  for (let i = 0; i < 40 && pRecv.data.loading; i++) await wait(20);
  check('推荐页 onLoad 回填了 URL 带来的 narrow',
    pRecv.data.narrow.budget === 10 && pRecv.data.narrow.maxSpicy === 0
    && pRecv.data.narrow.meat === '素' && pRecv.data.narrow.flavors.includes('家常'),
    JSON.stringify(pRecv.data.narrow));
  check('推荐页回填后 filterSummary 与 narrowed 同步',
    pRecv.data.narrowed === true && pRecv.data.filterSummary.includes('¥10'),
    `${pRecv.data.narrowed} / ${pRecv.data.filterSummary}`);
  check('推荐页回填后多选 picked 视图态同步',
    pRecv.data.flavorPicked['家常'] === true && pRecv.data.eatPicked['解馋'] === true
    && pRecv.data.staplePicked['面'] === true,
    JSON.stringify([pRecv.data.flavorPicked, pRecv.data.eatPicked, pRecv.data.staplePicked]));
  check('推荐页回填条件后结果确实满足（不辣/预算）',
    pRecv.data.main === null
    || (Number(pRecv.data.main.price) <= 10 && Number(pRecv.data.main.spicy) === 0),
    pRecv.data.main && `${pRecv.data.main.name} ¥${pRecv.data.main.price} 辣${pRecv.data.main.spicy}`);

  // 推荐页无参数时行为不变（旧入口 / 直接打开）
  const pPlain = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  pPlain.onLoad();
  for (let i = 0; i < 40 && pPlain.data.loading; i++) await wait(20);
  check('推荐页不传 narrow 时是默认未筛选（兼容旧入口）',
    pPlain.data.narrowed === false && pPlain.data.narrow.budget === 0,
    `${pPlain.data.narrowed} / ${JSON.stringify(pPlain.data.narrow)}`);

  // 「重辣」档在引擎里真生效：上限 3 不排辣度为 3 的菜，上限 0 则排掉。
  // 用两道最小合成菜验证分档语义，而不是去兜底数据里碰运气 —— 真实菜单目前
  // 一道辣菜都没有（全是 0），靠数据的话这条断言会随菜单季节性失效。
  const eng = require(path.join(ROOT, 'miniprogram/utils/recommend'));
  const mkDish = (id, spicy, tags) => ({
    id, name: `合成-${id}`, stall: '测试商家', location: '食堂', meal: '中|晚',
    price: 10, spicy, meat: '荤', staple: '饭', tags,
    allergens: '无', calories: 500, available: '是', weight: 1,
  });
  const hotDishes = [mkDish('t-hot', 3, '重辣'), mkDish('t-mild', 0, '清淡')];
  const baseProfile = { likeTags: [], avoidTags: [], allergens: [], avoidStaples: [], maxSpicy: 3, budget: 0, updatedAt: 0 };
  const rHot3 = eng.recommend(hotDishes, baseProfile, [], { narrow: { maxSpicy: 3 } });
  const rHot0 = eng.recommend(hotDishes, baseProfile, [], { narrow: { maxSpicy: 0 } });
  check('「重辣」档（上限3）不排除辣度3的菜',
    rHot3.ok && rHot3.kept === hotDishes.length,
    `kept=${rHot3.kept}/${hotDishes.length}`);
  check('对照：上限0（不辣）只剩不辣的那道',
    rHot0.kept === 1 && rHot0.main && rHot0.main.id === 't-mild',
    `kept=${rHot0.kept} main=${rHot0.main && rHot0.main.id}`);

  // ────────────────── 新增筛选条件的交互 ──────────────────
  const pNew = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  pNew.onLoad();
  for (let i = 0; i < 40 && pNew.data.loading; i++) await wait(20);

  pNew.onToggleFilter();

  // 热量筛选已移除：narrow 里不该再有这个字段，传进去也不该生效
  check('热量筛选已从页面移除',
    !('maxCalories' in pNew.data.narrow) && pNew.data.caloriesOpts === undefined,
    JSON.stringify(Object.keys(pNew.data.narrow)));

  // 风味标签（用菜单里真实存在的标签，避免断言依赖已经删掉的选项）
  pNew.onToggleFlavor({ currentTarget: { dataset: { value: '家常' } } });
  await wait(20);
  check('风味「家常」被勾选',
    pNew.data.narrow.flavors.includes('家常') && pNew.data.flavorPicked['家常'] === true,
    JSON.stringify(pNew.data.narrow.flavors));
  check('摘要里出现风味条件', pNew.data.filterSummary.includes('家常'),
    pNew.data.filterSummary);
  if (pNew.data.main) {
    check('风味筛选后结果都含该风味',
      [pNew.data.main, ...pNew.data.alts].filter(Boolean)
        .every((d) => d.tags.includes('家常')),
      [pNew.data.main, ...pNew.data.alts].filter(Boolean).map((d) => d.tags.join('/')).join(' | '));
  }

  // 风味多选
  pNew.onToggleFlavor({ currentTarget: { dataset: { value: '下饭' } } });
  await wait(20);
  check('风味可多选', pNew.data.narrow.flavors.length === 2,
    JSON.stringify(pNew.data.narrow.flavors));

  // 吃法标签
  pNew.onToggleEat({ currentTarget: { dataset: { value: '解馋' } } });
  await wait(20);
  check('吃法「解馋」被勾选',
    pNew.data.narrow.eats.includes('解馋') && pNew.data.eatPicked['解馋'] === true,
    JSON.stringify(pNew.data.narrow.eats));
  if (pNew.data.main) {
    check('吃法筛选后结果都含该吃法',
      [pNew.data.main, ...pNew.data.alts].filter(Boolean)
        .every((d) => d.tags.includes('解馋')),
      [pNew.data.main, ...pNew.data.alts].filter(Boolean).map((d) => d.tags.join('/')).join(' | '));
  }

  // 「管饱」在面板上是 label，数据库值是「饱腹」——摘要要用面板说法
  pNew.onClearFilter();
  await wait(20);
  pNew.onToggleEat({ currentTarget: { dataset: { value: '饱腹' } } });
  await wait(20);
  check('摘要用面板说法「管饱」而非数据库值「饱腹」',
    pNew.data.filterSummary.includes('管饱'), pNew.data.filterSummary);

  // 距离筛选（2026-11-19 新增）：勾了片区只推该片区，摘要同步
  pNew.onClearFilter();
  await wait(20);
  pNew.onToggleLocation({ currentTarget: { dataset: { value: '堕落街' } } });
  await wait(20);
  check('勾「堕落街」后 narrow.locations 与 picked 视图态同步',
    pNew.data.narrow.locations.join() === '堕落街'
    && pNew.data.locationPicked['堕落街'] === true,
    JSON.stringify([pNew.data.narrow.locations, pNew.data.locationPicked]));
  check('勾距离后摘要出现「堕落街」', pNew.data.filterSummary.includes('堕落街'),
    pNew.data.filterSummary);
  if (pNew.data.main) {
    check('距离筛选后结果都在堕落街',
      [pNew.data.main, ...pNew.data.alts].filter(Boolean)
        .every((d) => d.location === '堕落街'),
      [pNew.data.main, ...pNew.data.alts].filter(Boolean).map((d) => d.location).join('/'));
  }

  // 取消勾选
  pNew.onToggleLocation({ currentTarget: { dataset: { value: '堕落街' } } });
  await wait(20);
  check('再点一下取消距离勾选', pNew.data.narrow.locations.length === 0,
    JSON.stringify(pNew.data.narrow.locations));

  // 清除筛选要把所有新增项清掉
  pNew.onToggleFlavor({ currentTarget: { dataset: { value: '家常' } } });
  await wait(20);
  pNew.onClearFilter();
  await wait(20);
  check('清除筛选同时清空风味/吃法/主食/距离',
    pNew.data.narrow.flavors.length === 0
    && pNew.data.narrow.eats.length === 0
    && pNew.data.narrow.locations.length === 0
    && pNew.data.staplePicked && Object.keys(pNew.data.staplePicked).length === 0,
    JSON.stringify(pNew.data.narrow));
  check('清除后 flavorPicked / eatPicked / locationPicked 都清空',
    Object.keys(pNew.data.flavorPicked || {}).length === 0
    && Object.keys(pNew.data.eatPicked || {}).length === 0
    && Object.keys(pNew.data.locationPicked || {}).length === 0,
    JSON.stringify([pNew.data.flavorPicked, pNew.data.eatPicked, pNew.data.locationPicked]));

  // ────────────────── 13. UGC 入口的降级路径 ──────────────────
  section('【13】UGC 入口：未配置云开发时的降级');

  const homeUgc = makePage(path.join(ROOT, 'miniprogram/pages/index/index.js'));
  homeUgc.onLoad();

  let pubUrl = '';
  const origNavPub = global.wx.navigateTo;
  global.wx.navigateTo = (o) => { pubUrl = o.url; };
  homeUgc.onGoPublish();
  global.wx.navigateTo = origNavPub;
  check('首页悬浮「投稿」跳发布页', pubUrl === '/pages/publish/publish', pubUrl);

  let mineUrl = '';
  const origNavMine = global.wx.navigateTo;
  global.wx.navigateTo = (o) => { mineUrl = o.url; };
  homeUgc.onGoMine();
  global.wx.navigateTo = origNavMine;
  check('首页「我的投稿」跳 my 页', mineUrl === '/pages/my/my', mineUrl);

  const pub = makePage(path.join(ROOT, 'miniprogram/pages/publish/publish.js'));
  pub.onLoad();
  check('发布页识别云开发未就绪并给出可执行提示',
    pub.data.cloudReady === false && pub.data.cloudError.includes('云开发'),
    `${pub.data.cloudReady} / ${pub.data.cloudError}`);
  check('未就绪时停在第一步（店铺），不渲染后续表单',
    pub.data.step === 0 && pub.data.stepTitle.includes('店铺'),
    `${pub.data.step} / ${pub.data.stepTitle}`);
  check('发布页选项来自统一契约（辣度/荤素/时段）',
    pub.data.spicyOpts.length === 4
    && pub.data.meatOpts.length === 3
    && pub.data.mealOpts.length === 3,
    `${pub.data.spicyOpts.length}/${pub.data.meatOpts.length}/${pub.data.mealOpts.length}`);

  // 表单校验：缺坐标不能进下一步，错误要落到字段上（不是只弹个 Toast）
  pub.setData({ cloudReady: true });
  pub.setData({
    newShop: {
      shop_name: '测试店',
      address: '测试地址',
      area: '食堂',
      latitude: null,
      longitude: null,
      location_name: '',
    },
  });
  await pub.nextFromShop();
  check('店铺缺地图选点时停在第一步并标出 location',
    pub.data.step === 0 && Boolean(pub.data.errors.location),
    `step=${pub.data.step} errors=${JSON.stringify(pub.data.errors)}`);

  // 坐标补齐后，云函数不可用（mock 环境没有 wx.cloud）不能让页面假装成功
  pub.setData({
    newShop: {
      shop_name: '测试店',
      address: '测试地址',
      area: '食堂',
      latitude: 30.5,
      longitude: 114.4,
      location_name: '测试点',
    },
  });
  await pub.nextFromShop();
  check('云函数不可用时提交失败、停留第 1 步、不伪造店铺',
    pub.data.step === 0 && pub.data.createdShop === null,
    `step=${pub.data.step} shop=${JSON.stringify(pub.data.createdShop)}`);

  // 菜品校验：没图 / 没名字都要拦住，且提示落在对应字段
  pub.setData({ step: 1, stepTitle: '添加菜品' });
  pub.nextFromDish();
  check('菜品缺名称被拦住', Boolean(pub.data.errors.dish_name),
    JSON.stringify(pub.data.errors));
  pub.setData({
    form: Object.assign({}, pub.data.form, {
      dish_name: '测试菜',
      price: '12',
    }),
    images: [],
  });
  pub.nextFromDish();
  check('菜品没图被拦住', Boolean(pub.data.errors.image_urls),
    JSON.stringify(pub.data.errors));
  pub.setData({ images: [{ tempFilePath: '/tmp/a.jpg', size: 1024 }] });
  pub.nextFromDish();
  check('菜品填全后能进入确认步骤，且摘要已生成',
    pub.data.step === 2 && pub.data.confirmMeal === '全天',
    `step=${pub.data.step} meal=${pub.data.confirmMeal}`);

  const mine = makePage(path.join(ROOT, 'miniprogram/pages/my/my.js'));
  mine.onShow();
  check('我的投稿在未配置云开发时给出降级提示',
    mine.data.ready === false && mine.data.error.includes('云开发'),
    `${mine.data.ready} / ${mine.data.error}`);

  const rev = makePage(path.join(ROOT, 'miniprogram/pages/review/review.js'));
  rev.onLoad();
  check('审核台在未配置云开发时给出降级提示',
    rev.data.ready === false && rev.data.error.includes('云开发'),
    `${rev.data.ready} / ${rev.data.error}`);

  // ─────────────────────────── 兜底链最后一环：无云端、无缓存 → 内置 demo
  // 上面的断言都用测试集跑，这一节专门验「内置兜底还在链路上」：
  // 兜底数据由 data/菜单模板.csv 生成，条数必须与 demo-dishes.js 一致。
  section('【兜底链】无云端无缓存时回落到内置 demo');
  const dishesMod = require(path.join(ROOT, 'miniprogram/utils/dishes'));
  dishesMod.clearCache();
  delete storage[dishesMod.CACHE_KEY];

  const pDemo = makePage(path.join(ROOT, 'miniprogram/pages/recommend/recommend.js'));
  pDemo.onLoad();
  for (let i = 0; i < 40 && pDemo.data.loading; i++) await wait(20);
  const demoDishes = require(path.join(ROOT, 'miniprogram/utils/demo-dishes'));
  check('回落到内置 demo 且菜品数与 demo-dishes.js 一致',
    pDemo.data.source === 'demo'
    && pDemo.dishes && pDemo.dishes.length === demoDishes.length,
    `${pDemo.data.source} / ${pDemo.dishes && pDemo.dishes.length} vs ${demoDishes.length}`);

  // ─────────────────────────── 汇总
  console.log('\n' + '='.repeat(64));
  if (fail === 0) {
    console.log(`[通过] ${pass} 项流程断言全部通过`);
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
