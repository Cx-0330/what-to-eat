/**
 * 纯规则层（云函数侧）—— 不 require wx-server-sdk，可在 Node 里直接测
 *
 * 这里放「判断」而不是「调用」：
 *   - 机审结果 → 处置结论（pass / manual / risky）
 *   - 审核状态机是否允许这次流转
 *   - 谁算管理员
 *   - 每日提交限额
 *
 * 把判断抽出来的好处：tools/test_ugc.js 可以覆盖这些分支（包括 87014、
 * review、接口报错），不用真的去调微信安全接口。
 */

const STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
};

const DECISIONS = [STATUS.APPROVED, STATUS.REJECTED];
const COLLECTIONS = ['shops', 'dishes'];

/** 机审场景值：1 资料 / 2 评论 / 3 论坛 / 4 社交日志 */
const SCENE_PROFILE = 1;
const SCENE_COMMENT = 2;

/** 每人 24 小时最多提交多少条（店铺 + 菜品合计），可用环境变量覆盖 */
const DAILY_LIMIT = 10;

/** 解析 ADMIN_OPENIDS 环境变量：逗号 / 分号 / 空白都算分隔符 */
function parseAdminList(raw) {
  return String(raw || '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 管理员判定：users.role === 'admin' 或 openid 在环境变量白名单里 */
function isAdmin(openid, user, envAdmins) {
  if (!openid) return false;
  if (user && user.role === 'admin') return true;
  return Array.isArray(envAdmins) && envAdmins.includes(openid);
}

/**
 * 文本机审结果 → 处置结论。
 * 微信 msgSecCheck v2 的 result.suggest 只有 pass / review / risky 三种；
 * 87014 是老接口的「内容违规」错误码，两种形态都要认。
 */
function mapTextVerdict(suggest, errcode) {
  if (String(errcode) === '87014') return 'risky';
  if (suggest === 'risky') return 'risky';
  if (suggest === 'review') return 'manual';
  if (suggest === 'pass') return 'pass';
  // 拿不到结论（接口报错 / 返回体异常）时按「需要人工复核」处理，
  // 绝不默认放行 —— 放行的终点是上线，这个决定不能由一次失败的调用做。
  return 'manual';
}

/** 图片机审结果：errcode 0 = 通过，87014 = 违规，其余一律人工 */
function mapImageVerdict(errcode) {
  if (String(errcode) === '87014') return 'risky';
  if (errcode === 0 || String(errcode) === '0') return 'pass';
  return 'manual';
}

/** 合并多次机审结论：任意 risky 即拦截；任意 manual 即标记人工重点看 */
function combineVerdicts(list) {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  return {
    risky: arr.includes('risky'),
    manual: arr.includes('manual'),
    allPass: arr.length > 0 && arr.every((v) => v === 'pass'),
  };
}

/** 审核状态机：允许 pending→通过/驳回，也允许纠正误判（通过↔驳回） */
function nextReviewState(current, decision) {
  if (!DECISIONS.includes(decision)) {
    return { ok: false, code: 'BAD_REQUEST', message: '审核结论只能是 approved 或 rejected' };
  }
  if (current === decision) {
    return { ok: false, code: 'NO_CHANGE', message: '这条已经是这个状态了' };
  }
  return { ok: true, status: decision };
}

/** 菜品通过的前置条件：所属店铺必须已通过，否则会出现「挂在没上线的店下的菜」 */
function canApproveDish(shopStatus) {
  return shopStatus === STATUS.APPROVED;
}

/** 限额判定（> = 已超） */
function rateLimitExceeded(count, limit) {
  const n = Number(count) || 0;
  const cap = Number(limit) > 0 ? Number(limit) : DAILY_LIMIT;
  return n >= cap;
}

module.exports = {
  STATUS,
  DECISIONS,
  COLLECTIONS,
  SCENE_PROFILE,
  SCENE_COMMENT,
  DAILY_LIMIT,
  parseAdminList,
  isAdmin,
  mapTextVerdict,
  mapImageVerdict,
  combineVerdicts,
  nextReviewState,
  canApproveDish,
  rateLimitExceeded,
};
