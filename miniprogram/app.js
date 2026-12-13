/**
 * app.js —— 小程序入口
 *
 * 职责：初始化云开发环境，并把它挂到 globalData 上供各页面复用。
 *
 * 关于 wx.cloud：这是微信云开发官方客户端 SDK，由基础库内置，
 * 不需要 npm install，也没有第三方依赖。
 * 官方文档：https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/
 */
const config = require('./config/cloud');

App({
  globalData: {
    cloudReady: false,     // 云开发是否初始化成功
    cloudError: '',        // 初始化失败原因（方便页面展示）
    db: null,              // 云数据库实例
    envId: config.envId,   // 真正的环境 ID（首页要显示它、要能复制它）
    envPlaceholder: true,  // 是不是还停在占位符上（'PUT_YOUR_ENV_ID_HERE'）
    collections: config.collections,
  },

  onLaunch() {
    const isPlaceholder = config.envId === 'PUT_YOUR_ENV_ID_HERE';
    this.globalData.envPlaceholder = isPlaceholder;

    if (!wx.cloud) {
      console.error('[云开发] 当前基础库不支持 wx.cloud，请升级微信/开发者工具');
      this.globalData.cloudError = '当前基础库不支持云开发，请升级微信版本';
      return;
    }

    if (isPlaceholder) {
      console.error('[云开发] 还没填环境 ID，见 miniprogram/config/cloud.js');
      this.globalData.cloudError = '还没配置云开发环境 ID';
      return;
    }

    try {
      wx.cloud.init({
        env: config.envId,
        traceUser: true,   // 在云开发控制台的「用户管理」里记录访问用户
      });
      this.globalData.cloudReady = true;
      this.globalData.db = wx.cloud.database();
      console.log('[云开发] 初始化成功，环境:', config.envId);
    } catch (err) {
      console.error('[云开发] 初始化失败:', err);
      this.globalData.cloudError = (err && err.message) || '云开发初始化失败';
    }
  },
});
