/**
 * 口味档案存储层 —— 云开发优先，本地兜底
 *
 * 为什么要有「本地兜底」：
 *   新手在填 cloud.js 的 envId 之前，云开发是不可用的。如果存储层硬依赖云端，
 *   这一步就完全跑不动，口味设置页会一直报错。所以设计成：
 *   云开发可用 → 存云端（多设备同步、给同学用）
 *   云开发不可用 → 存本地 Storage（自己先把流程跑通）
 *   两者读取时也是同样的优先级。
 *
 * 数据结构（与 docs/02 的菜单字段对齐）：
 *   {
 *     likeTags:      ['下饭','家常']   口味偏好，对应 dishes.tags
 *     avoidTags:     ['重辣']          反向筛选：不想要的口味
 *     allergens:     ['花生']          忌口/过敏，对应 dishes.allergens
 *     avoidStaples:  ['面']            不想吃的主食，对应 dishes.staple
 *     maxSpicy:      2                 辣度上限 0-3
 *     budget:        15                预算上限（元），0 表示不限
 *     updatedAt:     时间戳
 *   }
 */

const LOCAL_KEY = 'taste_profile_v1';

const DEFAULT_PROFILE = {
  likeTags: [],
  avoidTags: [],
  allergens: [],
  avoidStaples: [],
  maxSpicy: 3,
  budget: 0,
  updatedAt: 0,
};

/** 词表 —— 必须与 docs/02-菜单字段说明.md、tools/check_menu.py 完全一致 */
const VOCAB = {
  likeTags: [
    '清淡', '重口', '重辣', '微辣', '酸甜', '家常', '下饭', '汤面', '热乎',
    '便宜', '快餐', '出餐快', '饱腹', '解馋', '聚餐',
    '低卡', '减脂', '凉菜', '早餐', '加餐',
  ],
  allergens: ['花生', '鸡蛋', '奶', '麸质', '大豆', '鱼', '虾', '坚果'],
  avoidStaples: ['饭', '面', '粉', '粥'],
  maxSpicyRange: [0, 1, 2, 3],
  budgetRange: [0, 10, 15, 20],
};

/** 校验并归一化：丢掉词表外的值，防止脏数据进入推荐逻辑 */
function normalize(raw) {
  const p = Object.assign({}, DEFAULT_PROFILE, raw || {});
  const onlyIn = (arr, list) =>
    Array.isArray(arr) ? arr.filter((v) => list.includes(v)) : [];

  p.likeTags = onlyIn(p.likeTags, VOCAB.likeTags);
  p.allergens = onlyIn(p.allergens, VOCAB.allergens);
  p.avoidStaples = onlyIn(p.avoidStaples, VOCAB.avoidStaples);
  // avoidTags 用的也是口味词表
  p.avoidTags = onlyIn(p.avoidTags, VOCAB.likeTags);

  p.maxSpicy = VOCAB.maxSpicyRange.includes(Number(p.maxSpicy))
    ? Number(p.maxSpicy) : 3;
  p.budget = VOCAB.budgetRange.includes(Number(p.budget))
    ? Number(p.budget) : 0;
  p.updatedAt = Number(p.updatedAt) || 0;

  return p;
}

/** 是否已经完成冷启动（至少选了辣度上限 + 预算，其余可空） */
function isComplete(p) {
  return Boolean(p) && p.updatedAt > 0;
}

function readLocal() {
  try {
    const v = wx.getStorageSync(LOCAL_KEY);
    return v ? normalize(v) : null;
  } catch (e) {
    console.warn('[store] 读本地失败', e);
    return null;
  }
}

function writeLocal(p) {
  try {
    wx.setStorageSync(LOCAL_KEY, p);
    return true;
  } catch (e) {
    console.warn('[store] 写本地失败', e);
    return false;
  }
}

/**
 * 读取口味档案。
 * @returns {Promise<{profile, source: 'cloud'|'local'|'none'}>}
 */
async function loadProfile() {
  const app = getApp();
  const g = (app && app.globalData) || {};

  if (g.cloudReady && g.db) {
    try {
      const res = await g.db.collection(g.collections.tastes).limit(1).get();
      if (res.data && res.data.length) {
        return { profile: normalize(res.data[0]), source: 'cloud' };
      }
      // 云端没记录，但本地可能有（云端刚开通的情况）
      const local = readLocal();
      return { profile: local, source: local ? 'local' : 'none' };
    } catch (err) {
      console.warn('[store] 读云端失败，回退本地:', err);
    }
  }

  const local = readLocal();
  return { profile: local, source: local ? 'local' : 'none' };
}

/**
 * 保存口味档案。
 * @returns {Promise<{ok, source: 'cloud'|'local', message}>}
 */
async function saveProfile(profile) {
  const p = normalize(Object.assign({}, profile, { updatedAt: Date.now() }));

  const app = getApp();
  const g = (app && app.globalData) || {};

  // 先写本地：保证"我这一台"一定存下来，云失败也不丢
  writeLocal(p);

  if (g.cloudReady && g.db) {
    try {
      const col = g.db.collection(g.collections.tastes);
      const res = await col.limit(1).get();
      if (res.data && res.data.length) {
        await col.doc(res.data[0]._id).update({ data: p });
      } else {
        await col.add({ data: p });
      }
      return { ok: true, source: 'cloud', message: '已保存到云端' };
    } catch (err) {
      console.warn('[store] 写云端失败，仅存本地:', err);
      return {
        ok: true,
        source: 'local',
        message: '云端保存失败，已存本机（云开发可能未配置好）',
      };
    }
  }

  return {
    ok: true,
    source: 'local',
    message: '云开发未就绪，已存本机（配置好 envId 后会自动同步）',
  };
}

module.exports = {
  VOCAB,
  DEFAULT_PROFILE,
  normalize,
  isComplete,
  loadProfile,
  saveProfile,
};
