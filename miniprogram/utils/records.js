/**
 * 吃过记录存储层 —— 防腻算法的数据来源
 *
 * 为什么单独一层：records 是「近 7 天吃过什么」的唯一来源，
 * 一旦读写出错，防腻就失效，而防腻失效的症状是「推荐看起来没问题，但天天推同一道菜」。
 * 这种软失败最难发现，所以把它抽成独立模块，便于单独测试。
 *
 * 数据结构（与 README 数据模型一致）：
 *   { dishId: 'd001', stall: '2F川湘窗口', name: '宫保鸡丁',
 *     date: 2026-11-04T13:20:00+08:00 (ISO), dateKey: '2026-11-04',
 *     meal: '中', feedback: 'up'|'down'|'', ts: 毫秒 }
 *
 * 存了两套时间：date（精确时刻）+ dateKey（本地自然日）。
 * 只用 dateKey 算「近几天」——用 date 直接算会因时区把晚上那顿算成前一天。
 */

const LOCAL_KEY = 'eat_records_v1';
const MAX_LOCAL = 400;   // 本地最多保留的条数，防 Storage 无限膨胀

// ─────────────────────────────────────────────── 工具

function p2(n) {
  return String(n).padStart(2, '0');
}

/** 本地自然日 'YYYY-MM-DD'（不用 toISOString，那是 UTC，会差一天） */
function localDateKey(d) {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return null;
  return `${dt.getFullYear()}-${p2(dt.getMonth() + 1)}-${p2(dt.getDate())}`;
}

function makeRecord(dish, meal, feedback) {
  const now = new Date();
  return {
    dishId: dish.id,
    stall: dish.stall || '',
    name: dish.name || '',
    date: now.toISOString(),
    dateKey: localDateKey(now),
    meal: meal || '',
    feedback: feedback || '',
    ts: now.getTime(),
  };
}

// ─────────────────────────────────────────────── 本地

function readLocal() {
  try {
    const v = wx.getStorageSync(LOCAL_KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    console.warn('[records] 读本地失败', e);
    return [];
  }
}

function writeLocal(list) {
  try {
    // 按 ts 倒序保留最新 MAX_LOCAL 条
    const sorted = list.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
    wx.setStorageSync(LOCAL_KEY, sorted.slice(0, MAX_LOCAL));
    return true;
  } catch (e) {
    console.warn('[records] 写本地失败', e);
    return false;
  }
}

// ─────────────────────────────────────────────── 云端

function cloudCtx() {
  const app = getApp();
  const g = (app && app.globalData) || {};
  if (!g.cloudReady || !g.db) return null;
  return { db: g.db, col: g.collections.records };
}

// ─────────────────────────────────────────────── 对外

/**
 * 读取近 N 天的记录。
 * 云端可读则读云端（跨设备一致），否则读本地。两者都会再合并本地最新几条，
 * 因为刚吃完还没同步上网的这次不能丢，否则会立刻重复推荐同一道菜。
 *
 * @param {number} days
 * @returns {Promise<{records: object[], source: 'cloud'|'local'}>}
 */
async function loadRecentRecords(days) {
  const n = Number(days) > 0 ? Number(days) : 7;
  const since = new Date();
  since.setDate(since.getDate() - (n - 1));
  since.setHours(0, 0, 0, 0);
  const sinceKey = localDateKey(since);

  const local = readLocal().filter((r) => r && r.dateKey && r.dateKey >= sinceKey);
  const ctx = cloudCtx();

  if (!ctx) return { records: local, source: 'local' };

  try {
    const _ = ctx.db.command;
    const res = await ctx.db
      .collection(ctx.col)
      .where({ dateKey: _.gte(sinceKey) })
      .orderBy('ts', 'desc')
      .limit(100)
      .get();

    const cloud = (res.data || []).map((r) => ({
      dishId: r.dishId,
      stall: r.stall,
      name: r.name,
      date: r.date,
      dateKey: r.dateKey,
      meal: r.meal,
      feedback: r.feedback,
      ts: r.ts,
    }));

    // 合并：云端为准，但补上本地有而云端没有的（按 dishId+dateKey+meal 判重）
    const keyOf = (r) => `${r.dishId}|${r.dateKey}|${r.meal || ''}`;
    const seen = new Set(cloud.map(keyOf));
    const merged = cloud.concat(local.filter((r) => !seen.has(keyOf(r))));

    return { records: merged, source: 'cloud' };
  } catch (err) {
    console.warn('[records] 读云端失败，用本地:', err);
    return { records: local, source: 'local' };
  }
}

/**
 * 记一笔「我吃了这个」。
 * @returns {Promise<{ok, source}>}
 */
async function addRecord(dish, meal, feedback) {
  const rec = makeRecord(dish, meal, feedback);

  // 先写本地，保证不会因为网络/云端问题丢掉这一笔
  const local = readLocal();
  local.push(rec);
  writeLocal(local);

  const ctx = cloudCtx();
  if (ctx) {
    try {
      await ctx.db.collection(ctx.col).add({
        data: {
          dishId: rec.dishId,
          stall: rec.stall,
          name: rec.name,
          date: rec.date,
          dateKey: rec.dateKey,
          meal: rec.meal,
          feedback: rec.feedback,
          ts: rec.ts,
        },
      });
      return { ok: true, source: 'cloud' };
    } catch (err) {
      console.warn('[records] 写云端失败，仅存本地:', err);
      return { ok: true, source: 'local' };
    }
  }
  return { ok: true, source: 'local' };
}

/**
 * 给某道菜补一个 👍/👎。二值反馈就够用 —— 学生不会写点评，
 * 冷启动阶段要求评分只会拿到空数据。
 *
 * 关键行为：**找不到记录就插入，不能静默丢弃**。
 * 真实场景是「我没点『就吃这个』，但吃完了想表达一下好吃」——这时还没有记录，
 * 如果只做 update，用户的反馈会凭空消失，而且没有任何提示。
 *
 * @param {object} dishLike 至少要有 id；建议传完整菜品，这样自动插入时能带上 stall/name
 * @param {string} dateKey  哪一天（默认今天）
 */
async function setFeedback(dishLike, dateKey, feedback) {
  const dish = typeof dishLike === 'string'
    ? { id: dishLike }
    : (dishLike || {});
  if (!dish.id) return { ok: false, source: 'local' };

  const key = dateKey || localDateKey(new Date());
  const local = readLocal();
  const stamp = `${dish.id}|${key}`;

  const found = local.some((r) => r && (`${r.dishId}|${r.dateKey}`) === stamp);

  let next;
  if (found) {
    next = local.map((r) =>
      (r && (`${r.dishId}|${r.dateKey}`) === stamp
        ? Object.assign({}, r, { feedback })
        : r));
  } else {
    // 还没有这一笔：补插一条，反馈不会丢
    next = local.concat([Object.assign(
      makeRecord({ id: dish.id, stall: dish.stall || '', name: dish.name || '' }, '', ''),
      { dateKey: key, feedback }
    )]);
  }
  writeLocal(next);

  const ctx = cloudCtx();
  if (!ctx) return { ok: true, source: 'local', inserted: !found };

  try {
    const res = await ctx.db.collection(ctx.col)
      .where({ dishId: dish.id, dateKey: key })
      .get();
    const docs = res.data || [];
    if (docs.length) {
      for (const doc of docs) {
        await ctx.db.collection(ctx.col).doc(doc._id).update({ data: { feedback } });
      }
    } else {
      await ctx.db.collection(ctx.col).add({
        data: {
          dishId: dish.id,
          stall: dish.stall || '',
          name: dish.name || '',
          date: new Date().toISOString(),
          dateKey: key,
          meal: '',
          feedback,
          ts: Date.now(),
        },
      });
    }
    return { ok: true, source: 'cloud', inserted: !found };
  } catch (err) {
    console.warn('[records] 更新反馈失败（本地已保存）:', err);
    return { ok: true, source: 'local', inserted: !found };
  }
}

module.exports = {
  LOCAL_KEY,
  localDateKey,
  makeRecord,
  loadRecentRecords,
  addRecord,
  setFeedback,
};
