/**
 * 云函数 ugc 的客户端封装
 *
 * 一个云函数、一张 action 路由表（见 docs/13）：
 *   whoami / shops / submitShop / submitDish / mySubmissions /
 *   pendingList / review / adminStats / migrate
 *
 * 这一层只做三件事：
 *   1. 统一走 wx.cloud.callFunction，页面里不出现 callFunction 细节
 *   2. 统一把云函数返回的 code 翻成人话（页面直接 showToast）
 *   3. 云开发没配置时给一条可执行的提示，而不是抛一个看不懂的错
 */

const FUNCTION_NAME = 'ugc';

const CODE_TEXT = {
  NO_CLOUD: '云开发还没配置好，先看首页底部「管理员 · 环境与自检」',
  NO_OPENID: '拿不到微信身份，请在开发者工具或真机里试',
  BAD_REQUEST: '填写内容有问题，请检查后重试',
  RATE_LIMITED: '提交太频繁，休息一下再来',
  DUPLICATE: '这条已经提交过了，等审核结果就行',
  CONTENT_RISKY: '内容未通过安全检测，请修改后重试',
  SHOP_NOT_AVAILABLE: '这个店铺还在审核中，暂时不能给它加菜',
  SHOP_NOT_APPROVED: '店铺还没通过审核，先通过店铺再通过菜品',
  NOT_ADMIN: '需要管理员权限',
  NOT_FOUND: '找不到这条记录，可能已被删除',
  INTERNAL: '服务暂时不可用，请稍后再试',
  UNKNOWN_ACTION: '云函数版本太旧，请重新部署 cloudfunctions/ugc',
};

function isCloudReady() {
  const app = typeof getApp === 'function' ? getApp() : null;
  const g = (app && app.globalData) || {};
  return Boolean(g.cloudReady && typeof wx !== 'undefined' && wx.cloud);
}

function friendly(code, message) {
  return CODE_TEXT[code] || message || '操作失败，请稍后再试';
}

/**
 * 调云函数。
 * @returns {Promise<{ok:boolean, code?:string, message?:string, [key:string]:any}>}
 *          网络层异常不会 throw，统一返回 {ok:false, code:'NO_CLOUD'|'NETWORK'}
 */
async function call(action, data) {
  if (!isCloudReady()) {
    return { ok: false, code: 'NO_CLOUD', message: CODE_TEXT.NO_CLOUD };
  }
  try {
    const res = await wx.cloud.callFunction({
      name: FUNCTION_NAME,
      data: Object.assign({ action }, data || {}),
    });
    const out = (res && res.result) || null;
    if (!out) {
      return { ok: false, code: 'INTERNAL', message: '云函数没有返回结果，请检查是否已部署' };
    }
    if (!out.ok) {
      return Object.assign({}, out, { message: friendly(out.code, out.message) });
    }
    return out;
  } catch (err) {
    const raw = String((err && (err.errMsg || err.message)) || err);
    const notDeployed = /not found|-501000|FunctionName|FUNCTION_NOT_FOUND/i.test(raw);
    console.error('[ugc-api]', action, err);
    return {
      ok: false,
      code: notDeployed ? 'UNKNOWN_ACTION' : 'NETWORK',
      message: notDeployed
        ? '云函数 ugc 还没部署：右键 cloudfunctions/ugc →「上传并部署：云端安装依赖」'
        : '网络或云服务异常，请稍后再试',
    };
  }
}

module.exports = {
  FUNCTION_NAME,
  CODE_TEXT,
  isCloudReady,
  friendly,
  call,
  whoami: () => call('whoami'),
  shops: () => call('shops'),
  submitShop: (shop) => call('submitShop', { shop }),
  submitDish: (dish) => call('submitDish', { dish }),
  mySubmissions: () => call('mySubmissions'),
  pendingList: () => call('pendingList'),
  review: (payload) => call('review', payload),
  adminStats: () => call('adminStats'),
  migrate: () => call('migrate'),
};
