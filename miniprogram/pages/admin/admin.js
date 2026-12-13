/**
 * 管理员页 —— 环境 / 地基自检 / 数据量
 *
 * 由原首页（骨架自检页）整体迁入，逻辑一行没删：
 *   云开发初始化 → 数据库连通 → 三个集合存在 → 菜品数据可读
 *   + 一键创建集合 + 复制真实 envId + 基础库/平台信息。
 *
 * 为什么要单独开一页（第 6 模块改造）：
 *   这些都是前后端地基信息，普通用户站在食堂门口根本不关心，
 *   堆在首页只会让 UI 显得又满又"死板"。现在首页只留一个主 CTA，
 *   管理员从首页底部的低调链接进来，功能一个不少。
 */

const app = getApp();
const dishesRepo = require('../../utils/dishes');

/**
 * 菜品来源文案 —— 与推荐页底部「数据来源」保持同一套说法。
 * 这一行是给管理员看「小程序现在到底读的哪份菜单」的：
 * 换完菜单还是旧菜时，先看这里是「云数据库」还是「本地缓存」，
 * 就知道该去清云端集合，还是该清本机缓存。
 */
const SOURCE_TEXT = {
  cloud: '云数据库',
  cache: '本地缓存（上次从云端读到）',
  memory: '会话缓存',
  demo: '内置数据（随代码发布）',
};

/**
 * 判断这个错误是不是「集合不存在」。
 *
 * 这里踩过一个真坑：第一版正则写的是 /not exists/，而云端实际报的是
 *   dishes([ResourceNotFound] Db or Table not exist: dishes. ...)
 * 是 "not exist"（没有 s）—— 一字之差，判成了"读取失败"而不是"缺失"，
 * 结果「一键创建集合」按钮压根没出现。
 *
 * 所以这里同时匹配多种真实格式，宁可多认几个关键字，也不要漏判：
 *   -502005 / DATABASE_COLLECTION_NOT_EXIST     旧版错误码
 *   ResourceNotFound / Db or Table not exist     新版报错文案
 */
function isCollectionNotExist(r) {
  const msg = String((r && r.msg) || '');
  const code = String((r && r.code) || '');
  const hay = msg + ' ' + code;
  return /-502005/i.test(hay)
    || /DATABASE_COLLECTION_NOT_EXIST/i.test(hay)
    || /ResourceNotFound/i.test(hay)
    || /Db\s*or\s*Table\s*not\s*exist/i.test(hay)
    || /collection\s*not\s*exist/i.test(hay);
}

Page({
  data: {
    checks: [],          // [{ key, label, status: 'ok'|'bad'|'wait', detail }]
    checking: false,
    dishCount: 0,
    shopCount: 0,
    userCount: 0,
    tasteCount: 0,
    recordCount: 0,
    envId: '',           // 真正的环境 ID（占位符状态下显示提示语）
    envState: 'unset',   // 'ok' | 'placeholder' | 'error'
    baseInfo: '',
    needInitDb: false,   // 集合有缺失 → 显示「一键创建」按钮
    initing: false,
    dishSource: '',          // 推荐页当前读到的菜品来源：cloud/cache/memory/demo
    dishSourceText: '',      // 上面那行的中文说法
    dishLoaded: 0,           // 推荐页当前实际能用的菜品条数
    dishLegacy: false,       // 云端还有「没有 status」的旧文档（建议迁移）
    clearingCache: false,    // 正在清本地菜单缓存

    // UGC 审核台摘要（走云函数 ugc 的 adminStats）
    ugcLoading: false,
    ugcError: '',
    isAdmin: false,
    openid: '',
    pendingShops: 0,
    pendingDishes: 0,
    migrating: false,
  },

  onLoad() {
    const g = app.globalData || {};

    // 这一行要显示「真的环境 ID」，而不是「已初始化」这类状态文字 ——
    // 否则「点击复制」复制到的是一句没用的提示，而管理员恰恰需要把 ID 贴到别处。
    let envState;
    let envId;
    if (g.envPlaceholder) {
      envState = 'placeholder';
      envId = '还是占位符，去 config/cloud.js 填';
    } else if (g.cloudReady) {
      envState = 'ok';
      envId = g.envId;
    } else {
      envState = 'error';
      envId = g.envId || '';   // 保留 ID 本身，方便核对是不是填错了
    }

    this.setData({ envId, envState });

    // 基础库与设备平台，排障时第一眼看这个
    // SDKVersion 在 getAppBaseInfo，platform 在 getDeviceInfo（旧接口为 getSystemInfoSync）
    let sdk = '?';
    let platform = '?';
    try {
      const appInfo = wx.getAppBaseInfo ? wx.getAppBaseInfo()
        : (wx.getSystemInfoSync ? wx.getSystemInfoSync() : {});
      sdk = appInfo.SDKVersion || sdk;
      const devInfo = wx.getDeviceInfo ? wx.getDeviceInfo()
        : (wx.getSystemInfoSync ? wx.getSystemInfoSync() : {});
      platform = devInfo.platform || platform;
    } catch (e) {
      console.warn('[自检] 读取基础信息失败', e);
    }
    this.setData({ baseInfo: `基础库 ${sdk} · ${platform}` });

    this.runChecks();
    this.refreshDishSource();
    this.loadUgcStats();
  },

  /**
   * UGC 摘要：待审数量 + 我是不是管理员。
   * 走云函数（而不是客户端直查）：pending 文档不应该对普通用户可见，
   * 审核权限也必须由服务端判。
   */
  async loadUgcStats() {
    const g = app.globalData || {};
    if (!g.cloudReady || !wx.cloud || !wx.cloud.callFunction) {
      this.setData({ ugcError: '云开发未就绪，UGC 统计跳过' });
      return;
    }
    this.setData({ ugcLoading: true, ugcError: '' });
    try {
      const res = await wx.cloud.callFunction({ name: 'ugc', data: { action: 'adminStats' } });
      const out = res && res.result;
      if (!out || !out.ok) {
        throw new Error((out && out.message) || '云函数返回异常');
      }
      this.setData({
        ugcLoading: false,
        isAdmin: Boolean(out.isAdmin),
        openid: out.openid || '',
        pendingShops: out.pendingShops || 0,
        pendingDishes: out.pendingDishes || 0,
      });
    } catch (err) {
      const msg = String((err && (err.errMsg || err.message)) || err);
      const notDeployed = /not found|-501000|FunctionName|FUNCTION_NOT_FOUND/i.test(msg);
      this.setData({
        ugcLoading: false,
        ugcError: notDeployed
          ? '云函数 ugc 还没部署：右键 cloudfunctions/ugc →「上传并部署：云端安装依赖」，再回来刷新。'
          : msg,
      });
    }
  },

  onGoReview() {
    wx.navigateTo({ url: '/pages/review/review' });
  },

  /** 迁移旧菜单：补 status=approved + 建 users/shops 集合（幂等，可重复点） */
  async onMigrateUgc() {
    if (this.data.migrating) return;
    if (!wx.cloud || !wx.cloud.callFunction) {
      wx.showToast({ title: '云开发未就绪', icon: 'none' });
      return;
    }
    this.setData({ migrating: true });
    try {
      const res = await wx.cloud.callFunction({ name: 'ugc', data: { action: 'migrate' } });
      const out = (res && res.result) || {};
      if (!out.ok) {
        wx.showModal({ title: '迁移失败', content: out.message || '未知错误', showCancel: false });
        return;
      }
      wx.showModal({
        title: '迁移完成',
        content: `新建集合 ${out.created.length} 个，补 status 的旧菜品 ${out.backfilled} 条。`,
        showCancel: false,
        success: () => {
          this.runChecks();
          this.refreshDishSource(true);
          this.loadUgcStats();
        },
      });
    } catch (err) {
      const msg = String((err && (err.errMsg || err.message)) || err);
      wx.showModal({
        title: '迁移失败',
        content: /not found|-501000|FunctionName/i.test(msg)
          ? '先部署 cloudfunctions/ugc（上传并部署：云端安装依赖）。'
          : msg,
        showCancel: false,
      });
    } finally {
      this.setData({ migrating: false });
    }
  },

  /**
   * 读一次「推荐页实际拿到的菜品」（走 dishes.js 的真实读取链：云端 → 缓存 → 内置）。
   * 与上面自检里的 dishCount 不是一回事：那个是云端集合的原始条数（包括停售的旧菜），
   * 这个是推荐页真拿去推荐的那一份 —— 换菜单后两者不一致，问题就在这里。
   */
  async refreshDishSource(force) {
    try {
      const r = await dishesRepo.loadDishes(!!force);
      this.setData({
        dishSource: r.source,
        dishSourceText: SOURCE_TEXT[r.source] || r.source,
        dishLoaded: r.count,
        dishLegacy: Boolean(r.legacyStatus),
      });
    } catch (e) {
      console.warn('[自检] 读菜品来源失败', e);
      this.setData({ dishSource: '', dishSourceText: '读取失败', dishLoaded: 0 });
    }
  },

  /** 清本机菜品缓存：换完菜单、小程序还显示旧菜时按这个，然后重进推荐页 */
  async onClearDishCache() {
    if (this.data.clearingCache) return;
    this.setData({ clearingCache: true });
    try {
      dishesRepo.clearCache();
      await this.refreshDishSource(true);
      wx.showToast({ title: '已清空本地菜单缓存', icon: 'none' });
    } finally {
      this.setData({ clearingCache: false });
    }
  },

  /** 把单条检查结果推进列表 */
  pushCheck(key, label, status, detail) {
    const checks = this.data.checks.filter((c) => c.key !== key);
    checks.push({ key, label, status, detail });
    // 保持固定顺序，避免检查是异步的、顺序乱跳
    const order = ['cloud', 'db', 'collections', 'data'];
    checks.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    this.setData({ checks });
  },

  async runChecks() {
    if (this.data.checking) return;
    this.setData({ checking: true, checks: [] });

    const g = app.globalData || {};
    const cols = g.collections || {};
    const colCount = Object.keys(cols).length;

    // ---- 1. 云开发是否初始化 ----
    if (!g.cloudReady || !g.db) {
      this.pushCheck('cloud', '云开发初始化', 'bad',
        g.cloudError || '未初始化，检查 config/cloud.js 里的 envId');
      this.pushCheck('db', '数据库连接', 'wait', '云开发未就绪，跳过');
      this.pushCheck('collections', '集合自检', 'wait', '云开发未就绪，跳过');
      this.pushCheck('data', '菜品数据', 'wait', '云开发未就绪，跳过');
      // 云开发没就绪时不该显示建库按钮（建也建不成，会报云函数找不到），
      // 但要保证这个 flag 回到 false，免得上一轮的 true 残留下来
      this.setData({ checking: false, needInitDb: false });
      return;
    }
    this.pushCheck('cloud', '云开发初始化', 'ok', '环境已连接');
    this.pushCheck('db', '数据库连接', 'ok', 'db 实例可用');

    // ---- 2. 三个集合是否存在 + 各有多少条 ----
    const db = g.db;
    const results = {};

    for (const [key, name] of Object.entries(cols)) {
      try {
        const res = await db.collection(name).count();
        results[key] = { ok: true, count: res.total };
      } catch (err) {
        results[key] = {
          ok: false,
          count: 0,
          // 云开发的错误对象字段不固定：errMsg / message / errCode 都可能带信息
          msg: (err && (err.errMsg || err.message)) || String(err),
          code: (err && (err.errCode || err.code)) || '',
        };
      }
    }

    const missing = [];
    const broken = [];
    for (const [key, name] of Object.entries(cols)) {
      const r = results[key];
      if (!r.ok) {
        if (isCollectionNotExist(r)) missing.push(name);
        else broken.push(`${name}(${r.msg})`);
      }
    }

    if (missing.length === 0 && broken.length === 0) {
      this.pushCheck('collections', '集合自检', 'ok',
        `${colCount} 个集合全部存在：${Object.values(cols).join(' / ')}`);
    } else if (missing.length) {
      this.pushCheck('collections', '集合自检', 'bad',
        `缺失 ${missing.join('、')}，点下面的「一键创建」或到控制台手动建`);
    } else {
      this.pushCheck('collections', '集合自检', 'bad',
        `读取失败：${broken.join('；')}`);
    }

    // 只要集合这一行是红的，就给出「一键创建」按钮。
    // 用「有没有缺失」判断其实更窄：读取失败（比如权限问题）时集合可能根本不存在，
    // 这时也该让人一键试一下建库，而不是只能看报错。
    this.setData({ needInitDb: missing.length > 0 || broken.length > 0 });

    // ---- 3. 菜品数据 ----
    const dishResult = results[cols.dishes] || results.dishes;
    const dishCount = dishResult && dishResult.ok ? dishResult.count : 0;
    if (!dishResult || !dishResult.ok) {
      this.pushCheck('data', '菜品数据', 'bad', 'dishes 集合读不到，先补集合');
    } else if (dishCount === 0) {
      this.pushCheck('data', '菜品数据', 'bad',
        'dishes 是空的，请导入 data/菜单模板.csv（冲突模式选 Upsert）');
    } else if (dishCount < 20) {
      this.pushCheck('data', '菜品数据', 'bad',
        `只有 ${dishCount} 条，少于 20 条会让「换一个」很快抽空候选池`);
    } else {
      this.pushCheck('data', '菜品数据', 'ok', `${dishCount} 条，够跑了`);
    }

    this.setData({
      checking: false,
      dishCount,
      shopCount: results[cols.shops] && results[cols.shops].ok
        ? results[cols.shops].count : 0,
      userCount: results[cols.users] && results[cols.users].ok
        ? results[cols.users].count : 0,
      tasteCount: results[cols.tastes] && results[cols.tastes].ok
        ? results[cols.tastes].count : 0,
      recordCount: results[cols.records] && results[cols.records].ok
        ? results[cols.records].count : 0,
    });
  },

  onRetry() {
    this.runChecks();
  },

  /**
   * 一键创建集合（调用 cloudfunctions/initDb）。
   * 云函数要先部署：开发者工具里右键 cloudfunctions/initDb →「上传并部署：云端安装依赖」。
   */
  async onInitDb() {
    if (this.data.initing) return;
    this.setData({ initing: true });

    try {
      const res = await wx.cloud.callFunction({ name: 'initDb', data: {} });
      const out = (res && res.result) || {};
      wx.showModal({
        title: out.ok ? '集合已就绪' : '创建失败',
        content: out.message || JSON.stringify(out),
        showCancel: false,
        success: () => this.runChecks(),
      });
    } catch (err) {
      // 最常见的失败原因是云函数还没部署（报 -501000 / function not found）
      const msg = (err && (err.errMsg || err.message)) || String(err);
      const notDeployed = /not found|-501000|FunctionName/i.test(msg);
      wx.showModal({
        title: notDeployed ? '云函数还没部署' : '调用失败',
        content: notDeployed
          ? '先在开发者工具里右键 cloudfunctions/initDb →「上传并部署：云端安装依赖」，然后再点这个按钮。'
          : msg,
        showCancel: false,
      });
      console.error('[initDb] 调用失败', err);
    } finally {
      this.setData({ initing: false });
    }
  },

  /**
   * 环境行的提示逻辑（原「点击复制环境 ID」已移除，2026-11-14）：
   * wx.setClipboardData 触发微信隐私接口检测（Clipboard），而本小程序
   * 「未采集用户隐私」——提交审核时会被弹窗警告「相关隐私接口权限将被收回」。
   * 复制 envId 是纯管理员自用功能，不值得为它引入隐私接口声明：
   * 核对 ID 在开发者工具「云开发 → 设置 → 环境设置」里看更直接。
   * onCopyEnvId 保留一个空实现兜底（万一 WXML 残留绑定也不报错），不再写剪贴板。
   */
  onCopyEnvId() {
    // 已移除剪贴板写入。提示统一走上面的 env-tip 文案。
  },
});
