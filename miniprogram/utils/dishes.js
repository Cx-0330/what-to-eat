/**
 * 菜品库读取层 —— 云开发优先，本地兜底
 *
 * 为什么要有兜底：envId 没配好时，推荐页不能变成一个只能看不能用的页面。
 * 兜底数据放在 utils/demo-dishes.js，内容与 data/菜单模板.csv 同构。
 *
 * UGC 改造（docs/13）后多了一条硬规则：
 *   只有 status = approved 的菜品才能进入推荐候选池。
 *   用户刚提交的是 pending，机审通过也不等于上线 —— 必须人工审核。
 *
 * 取数逻辑（2026-12 起）：
 *   1) where({ available: '是', status: 'approved' })  ← 新模型 / 已迁移的旧菜单
 *   2) where({ available: '是', status: exists(false) }) ← 还没迁移的旧菜单
 *   3) 上面两条都空 → 全量取 available=是 再在 JS 里过滤
 *      （兼容不支持 command.exists 的旧基础库；pending 文档在这一步也会被
 *       isVisible() 挡掉，不会被展示）
 *
 * 为什么不在云函数里做「取菜单」：
 *   菜单是公开数据，客户端直读最省一次云函数冷启动；安全边界放在
 *   「审核通过才可读」的字段条件 + 集合权限上，而不是靠隐藏接口。
 */

const demo = require('./demo-dishes');
const adapter = require('./dish-adapter');

const CACHE_KEY = 'dishes_cache_v1';
const CACHE_TTL = 30 * 60 * 1000;   // 30 分钟：菜单不会分钟级变化，但也不能永远不刷新
const PAGE_SIZE = 20;               // 小程序端单次默认上限
const MAX_PAGES = 15;               // 最多 300 条，防止脏数据把首页拖死

let memoryCache = null;             // 会话内缓存，避免每点一次都查云端
let memoryAt = 0;
let memoryLegacy = false;           // 本次读到的菜单里是否还有「未迁移」的旧文档

function cloudCtx() {
  const app = getApp();
  const g = (app && app.globalData) || {};
  if (!g.cloudReady || !g.db) return null;
  return { db: g.db, col: g.collections.dishes };
}

/** 兜底来源必须是「与 CSV 同构」的数据，字段名不能改，否则推荐逻辑读不到。
 *  UGC 文档走 dish-adapter，转换成同一套字段。 */
function normalizeDish(d) {
  return adapter.normalize(d);
}

/** 分页取全一个条件的结果 */
async function fetchPages(ctx, where) {
  const all = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await ctx.db.collection(ctx.col)
      .where(where)
      .skip(page * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .get();
    const batch = (res && res.data) || [];
    all.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return all;
}

/**
 * 云端读取：已通过 + 未迁移旧数据两条查询合并。
 * 任何一条失败都不影响另一条 —— 旧菜单还在迁移前时，推荐页也必须能用。
 */
async function loadFromCloud(ctx) {
  const _ = ctx.db.command || {};
  const approved = await fetchPages(ctx, {
    available: '是',
    status: 'approved',
  });

  let legacy = [];
  try {
    if (typeof _.exists === 'function') {
      legacy = await fetchPages(ctx, {
        available: '是',
        status: _.exists(false),
      });
    }
  } catch (err) {
    // 旧基础库 / 权限限制：不致命，继续走全量兜底或已通过数据
    console.warn('[dishes] 旧菜单补查失败（status exists 不受支持）:', err);
  }

  if (!approved.length && !legacy.length) {
    // 最后兜底：可能是根本没有 status 字段的老环境。
    // 注意这里必须再过滤一次 —— 不能把 pending 文档当菜单展示。
    const raw = await fetchPages(ctx, { available: '是' });
    legacy = raw.filter((d) => adapter.isVisible(adapter.normalize(d)));
  }

  return { approved, legacy };
}

/** 合并两份结果并按 id 去重（同一文档不会同时命中两条查询，但脏数据可能出现重复 id） */
function mergeById(primary, secondary) {
  const seen = new Set();
  const out = [];
  primary.concat(secondary).forEach((d) => {
    const key = d && (d._id || d.id);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(d);
  });
  return out;
}

/**
 * 读取菜品库（只读 status=approved 或未迁移旧数据；停售的历史仍留在库里）
 * @returns {Promise<{dishes, source: 'cloud'|'cache'|'memory'|'demo', count, legacyStatus}>}
 */
async function loadDishes(forceRefresh) {
  const now = Date.now();
  if (!forceRefresh && memoryCache && now - memoryAt < CACHE_TTL) {
    return {
      dishes: memoryCache,
      source: 'memory',
      count: memoryCache.length,
      legacyStatus: memoryLegacy,
    };
  }

  const ctx = cloudCtx();
  if (ctx) {
    try {
      const { approved, legacy } = await loadFromCloud(ctx);
      const all = mergeById(approved, legacy);

      if (all.length) {
        const dishes = all
          .map(normalizeDish)
          .filter((d) => d && d.id && adapter.isVisible(d));
        memoryCache = dishes;
        memoryAt = now;
        memoryLegacy = legacy.length > 0;
        try {
          wx.setStorageSync(CACHE_KEY, {
            at: now,
            dishes,
            legacyStatus: memoryLegacy,
          });
        } catch (e) { /* 忽略 */ }
        return {
          dishes,
          source: 'cloud',
          count: dishes.length,
          legacyStatus: memoryLegacy,
        };
      }
    } catch (err) {
      console.warn('[dishes] 读云端失败，回退:', err);
    }
  }

  // 本地缓存（上一次从云端读到的）—— 和内存缓存一样受 CACHE_TTL 约束。
  //
  // 这里踩过一个真坑：原实现只看「缓存里有没有菜」，不看缓存多久了。
  // 于是云端一旦读不到（没配云开发 / 断网 / 权限被改），这台机器就永远显示
  // 上次那份旧菜单 —— 你改完 CSV、换了新菜单，小程序怎么看都是旧的。
  // 现在过期缓存直接丢弃，回落到随代码发布的内置数据（那份跟 CSV 同步）。
  try {
    const c = wx.getStorageSync(CACHE_KEY);
    const at = (c && c.at) || 0;
    if (c && Array.isArray(c.dishes) && c.dishes.length) {
      if (now - at < CACHE_TTL) {
        memoryCache = c.dishes;
        memoryAt = at;
        memoryLegacy = Boolean(c.legacyStatus);
        return {
          dishes: c.dishes,
          source: 'cache',
          count: c.dishes.length,
          legacyStatus: memoryLegacy,
        };
      }
      try { wx.removeStorageSync(CACHE_KEY); } catch (e) { /* 忽略 */ }
      console.warn('[dishes] 本地缓存已过期（超过 30 分钟），改用内置数据');
    }
  } catch (e) {
    console.warn('[dishes] 读缓存失败', e);
  }

  // 最后兜底：内置 demo，保证推荐页一定能出结果
  const dishes = demo.map(normalizeDish);
  memoryCache = dishes;
  memoryAt = now;
  memoryLegacy = false;
  return { dishes, source: 'demo', count: dishes.length, legacyStatus: false };
}

/** 清缓存（改了菜单 / 审核通过后想立刻生效时用） */
function clearCache() {
  memoryCache = null;
  memoryAt = 0;
  memoryLegacy = false;
  try { wx.removeStorageSync(CACHE_KEY); } catch (e) { /* 忽略 */ }
}

module.exports = {
  CACHE_KEY,
  loadDishes,
  clearCache,
  normalizeDish,
};
