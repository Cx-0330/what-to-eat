/**
 * 云函数：resetDishes —— 把 dishes 集合里的旧菜单删干净
 *
 * 为什么需要它（这是本项目最常被问到的一类问题）：
 *   云开发控制台的「导入」只做 Upsert / Insert，**不会删除 CSV 里没有的行**。
 *   所以「换菜单」的正确操作是「先清空集合，再导入」；只导入的话，旧菜单
 *   （示例数据 d001–d040）会原地留着，和新菜单（d101 起）混在一起。
 *   控制台手动勾选删除又容易只删掉当前这一页，看起来"还有一些旧的"。
 *
 * 为什么写成云函数而不是小程序里的按钮：
 *   小程序端只能删「自己创建的记录」，云端这些菜是控制台/别人建的，删不动；
 *   云函数端是管理员权限，能按条件批量删。代价是要先部署一次。
 *
 * 用法（开发者工具 → 云开发控制台 → 云函数 → resetDishes → 测试）：
 *   { "scope": "legacy" }                         只删旧示例（id 形如 d0xx，d001–d099）
 *   { "scope": "all", "confirm": "DELETE-ALL" }   清空整个集合（需 confirm，防手滑）
 *
 * UGC 提示（2026-12）：用户投稿的菜品没有 `id` 字段，`legacy` 不会误删它们；
 * 但 `scope: "all"` 会把用户投稿一起清空。换菜单请优先用 `legacy`。
 *
 * 返回：{ ok, scope, removed, remaining }
 *   removed   本次删掉多少条
 *   remaining 删完之后集合里还剩多少条（导入新 CSV 后应等于新菜单条数）
 *
 * 不碰 tastes / records：换了菜单不代表要吃货记录和口味档案。
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

// 云函数端一 次 where().remove() 有单次条数上限（100 条），
// 所以循环删到删不动为止。50 轮 = 5000 条，够任何规模的菜单。
const MAX_ROUNDS = 50;

exports.main = async (event) => {
  const db = cloud.database();
  const col = db.collection('dishes');

  const scope = (event && event.scope) === 'all' ? 'all' : 'legacy';

  // 清空整个集合是不可逆的，必须显式带 confirm
  if (scope === 'all' && (event && event.confirm) !== 'DELETE-ALL') {
    return {
      ok: false,
      scope,
      message: '清空整个 dishes 集合需要传 confirm: "DELETE-ALL"（防止手滑）',
    };
  }

  // legacy = 旧示例数据的 id 段（d001–d099）；新菜单从 d101 起，不会被误删
  const where = scope === 'all'
    ? {}
    : { id: db.RegExp({ regexp: '^d0[0-9]{2}$' }) };

  let removed = 0;
  for (let i = 0; i < MAX_ROUNDS; i++) {
    const res = await col.where(where).remove();
    const n = (res && res.stats && res.stats.removed) || 0;
    removed += n;
    if (!n) break;
  }

  const after = await col.count();

  return {
    ok: true,
    scope,
    removed,
    remaining: (after && after.total) || 0,
    message: `按 ${scope} 删掉 ${removed} 条，集合现在剩 ${(after && after.total) || 0} 条`,
  };
};