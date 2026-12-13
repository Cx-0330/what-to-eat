/**
 * 图片选择 / 压缩 / 上传
 *
 * 为什么压缩要在客户端做：
 *   security.imgSecCheck 单张上限 1MB（超了会直接报错）。手机原图动辄 3–8MB，
 *   不压缩根本过不了机审；而云函数里没有图像库，压不了。
 *   所以链路是：chooseMedia(compressed) → compressImage(质量 70) → 仍超 1MB 再压到 40。
 *
 * 为什么上传放在「提交时」而不是「选完就传」：
 *   用户选了三张又放弃，选完就传会在云存储里留一堆孤儿文件。
 *   提交时才传，失败能整单重试，语义更清楚（进度条也有东西可显示）。
 */

const MAX_IMAGES = 3;
const MAX_BYTES = 1024 * 1024;   // imgSecCheck 单张上限

function chooseMedia(count) {
  return new Promise((resolve, reject) => {
    wx.chooseMedia({
      count,
      mediaType: ['image'],
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success(res) {
        const files = (res && res.tempFiles) || [];
        resolve(files.map((f) => ({
          tempFilePath: f.tempFilePath,
          size: f.size || 0,
        })));
      },
      fail(err) {
        // 用户主动取消不算错误：返回空数组，页面什么都不做
        const msg = String((err && err.errMsg) || '');
        if (/cancel/i.test(msg)) resolve([]);
        else reject(err);
      },
    });
  });
}

function compressOnce(src, quality) {
  return new Promise((resolve) => {
    if (typeof wx.compressImage !== 'function') {
      resolve(src);
      return;
    }
    wx.compressImage({
      src,
      quality,
      success: (res) => resolve((res && res.tempFilePath) || src),
      fail: () => resolve(src),   // 压缩失败就用原图，交给服务端判大小
    });
  });
}

function fileSize(path) {
  return new Promise((resolve) => {
    try {
      wx.getFileInfo({
        filePath: path,
        success: (res) => resolve(Number(res.size) || 0),
        fail: () => resolve(0),
      });
    } catch (e) {
      resolve(0);
    }
  });
}

/**
 * 选图并压到 1MB 以内。
 * @returns {Promise<Array<{tempFilePath,size}>>}
 */
async function pickImages(remaining) {
  const max = Math.max(0, Math.min(MAX_IMAGES, Number(remaining) || MAX_IMAGES));
  if (!max) return [];
  const picked = await chooseMedia(max);
  const out = [];
  for (const f of picked) {
    let path = await compressOnce(f.tempFilePath, 70);
    let size = f.size || await fileSize(path);
    if (size > MAX_BYTES) {
      path = await compressOnce(path, 40);
      size = await fileSize(path) || size;
    }
    out.push({ tempFilePath: path, size });
  }
  return out;
}

function randomName() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 逐张上传到云存储。
 * @param {Array<{tempFilePath}>} images
 * @param {(done:number,total:number)=>void} [onProgress]
 * @returns {Promise<string[]>} fileID 列表
 */
async function uploadImages(images, onProgress) {
  const list = Array.isArray(images) ? images : [];
  const fileIDs = [];
  for (let i = 0; i < list.length; i++) {
    if (onProgress) onProgress(i, list.length);
    const res = await wx.cloud.uploadFile({
      cloudPath: `ugc/${randomName()}-${i}.jpg`,
      filePath: list[i].tempFilePath,
    });
    if (!res || !res.fileID) throw new Error('第 ' + (i + 1) + ' 张图片上传失败');
    fileIDs.push(res.fileID);
  }
  if (onProgress) onProgress(list.length, list.length);
  return fileIDs;
}

module.exports = {
  MAX_IMAGES,
  MAX_BYTES,
  pickImages,
  uploadImages,
  fileSize,
};
