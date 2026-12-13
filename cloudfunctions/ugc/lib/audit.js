/**
 * 微信内容安全接口封装（云函数侧）
 *
 * 合规红线（微信官方要求）：只要小程序存在用户生成内容（UGC），
 * 就必须接入内容安全检测，且**必须在云函数（后端）调用**。
 * 客户端直接调会暴露密钥，也绕不过审核。
 *
 * 两个接口：
 *   security.msgSecCheck（v2）—— 文本，按 openid + scene 判
 *   security.imgSecCheck       —— 图片，单张 ≤ 1MB
 *
 * 失败策略（重要）：
 *   接口报错时一律返回 manual（转人工），**绝不返回 pass**。
 *   机审失败不等于内容合规，最终上线必须经过人工审核。
 *   只有明确判违规（suggest=risky / errcode 87014）才拦截提交。
 */

const cloud = require('wx-server-sdk');
const rules = require('./rules');

const MAX_IMAGE_BYTES = 1024 * 1024;   // imgSecCheck 单张上限

function errCodeOf(err) {
  if (!err) return -1;
  const candidates = [err.errCode, err.errcode, err.code];
  for (const c of candidates) {
    if (c !== undefined && c !== null && String(c) !== '') return c;
  }
  const raw = `${err.errMsg || ''} ${err.message || ''}`;
  if (/87014/.test(raw)) return 87014;
  return -1;
}

function errTextOf(err) {
  return String((err && (err.errMsg || err.message)) || err || 'unknown');
}

/**
 * 文本检测。
 * @param {string} content 待检文本（≤2500 字）
 * @param {string} openid  提交者 openid（v2 必填）
 * @param {number} scene   1 资料 / 2 评论 / 3 论坛 / 4 社交日志
 */
async function textCheck(content, openid, scene) {
  const text = String(content == null ? '' : content).trim();
  if (!text) return { verdict: 'pass', skipped: true };
  // msgSecCheck v2 单次内容上限 2500 字，超长直接截断（字段本身有长度上限，
  // 这里只是防御脏数据，不改变实际存储内容）
  const payload = Array.from(text).slice(0, 2500).join('');

  try {
    const res = await cloud.openapi.security.msgSecCheck({
      content: payload,
      version: 2,
      scene: scene || rules.SCENE_PROFILE,
      openid,
    });
    const suggest = res && res.result && res.result.suggest;
    const label = (res && res.result && res.result.label) || '';
    return {
      verdict: rules.mapTextVerdict(suggest, res && res.errcode),
      label,
      errcode: res && res.errcode,
    };
  } catch (err) {
    const code = errCodeOf(err);
    return {
      verdict: rules.mapTextVerdict(undefined, code),
      label: '',
      errcode: code,
      error: errTextOf(err),
    };
  }
}

/**
 * 图片检测：先把云存储文件下载成 Buffer，再交给 imgSecCheck。
 * @param {string} fileID
 */
async function imageCheck(fileID) {
  const id = String(fileID || '');
  if (id.indexOf('cloud://') !== 0) {
    return { verdict: 'manual', reason: 'not_cloud_file' };
  }

  let buffer;
  try {
    const dl = await cloud.downloadFile({ fileID: id });
    buffer = dl && dl.fileContent;
  } catch (err) {
    return { verdict: 'manual', reason: 'download_failed', error: errTextOf(err) };
  }

  if (!buffer || !buffer.length) {
    return { verdict: 'manual', reason: 'empty_file' };
  }
  // 超 1MB 不硬闯接口（一定报错），转人工复核；客户端已尽力压到 1MB 内
  if (buffer.length > MAX_IMAGE_BYTES) {
    return { verdict: 'manual', reason: 'too_large', bytes: buffer.length };
  }

  const contentType = /\.png$/i.test(id) ? 'image/png' : 'image/jpeg';
  try {
    const res = await cloud.openapi.security.imgSecCheck({
      media: {
        contentType,
        value: buffer,
      },
    });
    return {
      verdict: rules.mapImageVerdict(res && res.errcode),
      errcode: res && res.errcode,
    };
  } catch (err) {
    const code = errCodeOf(err);
    return {
      verdict: rules.mapImageVerdict(code),
      errcode: code,
      error: errTextOf(err),
    };
  }
}

/** 违规被拦时删掉已上传的图片，避免云存储里留下永远没人会看的违规图 */
async function deleteFiles(fileList) {
  const list = Array.isArray(fileList) ? fileList.filter(Boolean) : [];
  if (!list.length) return { ok: true, deleted: 0 };
  try {
    const res = await cloud.deleteFile({ fileList: list });
    return { ok: true, deleted: (res && res.fileList && res.fileList.length) || list.length };
  } catch (err) {
    console.warn('[audit] 删除违规图片失败（不影响拦截结果）', errTextOf(err));
    return { ok: false, deleted: 0 };
  }
}

module.exports = {
  MAX_IMAGE_BYTES,
  textCheck,
  imageCheck,
  deleteFiles,
};
