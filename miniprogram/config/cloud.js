/**
 * 云开发环境配置
 *
 * envId 是你在开发者工具「云开发」里创建的环境 ID，形如 cloud1-xxxxxxxx。
 * 找法：开发者工具 → 顶部工具栏「云开发」→ 设置 → 环境设置 → 环境 ID
 *
 * 注意：这是「环境 ID」，不是环境名称，也不是 AppID。
 * AppID（wx 开头）在 project.config.json 里，两者是两件事。
 */
module.exports = {
  envId: 'PUT_YOUR_ENV_ID_HERE',

  // 集合名（建库时保持一致，改这里也要改云端）
  collections: {
    dishes: 'dishes',     // 菜品库（开发者录入手工菜单 + 用户投稿，靠 status 区分）
    shops: 'shops',       // 店铺（UGC 新增，含 GeoPoint 坐标与审核状态）
    users: 'users',       // 用户（openid / 昵称 / 角色，审核权限靠它）
    tastes: 'tastes',     // 用户口味档案
    records: 'records',   // 吃过记录
  },

  // UGC 云函数名（cloudfunctions/ugc）：提交 / 机审 / 审核 / 迁移都走它
  ugcFunction: 'ugc',
};
