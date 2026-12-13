# 13 · UGC 用户共建（投稿 → 云端存储 → 机审 → 人审 → 上线）

> 2026-12 新增模块。把「开发者手动录 CSV」升级成「用户在小程序里投稿，云端存储，
> 机审 + 人审双闸门，审核通过后进入推荐池」。
>
> 一句话：**提交只写 pending，机审只拦明显违规，上线必须人工点通过。**

---

## 一、改造前后

| | 改造前 | 改造后 |
|---|---|---|
| 菜品从哪来 | 开发者改 `data/菜单模板.csv` → 控制台导入 | 用户在发布页填表 → 云函数写库 |
| 店铺 | 只是 CSV 里的 `stall` 文本 | 独立 `shops` 集合，带文字地址 + GeoPoint 坐标 + 审核状态 |
| 图片 | 无 | `wx.chooseMedia` → 压缩 → 云存储 → `image_urls`（fileID 数组） |
| 内容安全 | 无（开发者自己录，默认可信） | `security.msgSecCheck`(v2) + `security.imgSecCheck`，只在云函数调 |
| 谁能进推荐池 | 所有 `available=是` | `available=是` **且** `status=approved` |
| 审核 | 无 | 管理员审核台（待审列表 / 通过 / 驳回原因） |
| 我的投稿 | 无 | 状态、驳回原因、时间 |

**不做的事（明确边界）**：不做用户编辑已通过的投稿（要改就重新投）、不做举报/评论/评分、
不做运营后台 Web 版、不做图片裁切。这些都在第十一节列为后续项。

---

## 二、数据模型

### 2.1 关系

```
users(_openid) 1 ──── n shops(owner_openid)
                         │ 1
                         │
                         └──── n dishes(shop_id)
users(_openid) 1 ──── n dishes(owner_openid)     ← 投稿人
```

- `dishes` 与旧菜单**共用同一个集合**：旧文档是 16 字段（CSV 导入），
  新文档是 UGC 字段（`source: 'ugc'`、`dish_name`、`shop_id`…）。
  读取时由 [dish-adapter.js](../miniprogram/utils/dish-adapter.js) 统一成引擎认识的形状。
- `shops._id` 就是 `dishes.shop_id`，这是唯一的外键关联。
- `dishes.shop_name` / `dishes.area` 是**冗余字段**：列表渲染和推荐引擎不想每次都 join。
  代价是店名改了要重审菜品——目前审核台不支持改店名，重建店铺等于新店，这个代价可以接受。

### 2.2 users

| 字段 | 类型 | 说明 |
|---|---|---|
| `_id` | string | 系统生成 |
| `_openid` | string | 微信唯一标识（云函数显式写入） |
| `nickname` | string | 可选，授权后写入；不强制 |
| `avatar_url` | string | 可选 |
| `role` | string | `user` / `admin`。审核权限靠它（也可用环境变量白名单） |
| `created_at` / `last_seen_at` | Date | 首次 / 最近访问 |

> 云函数 `ensureUser()` 在每次调用时 upsert。users 集合没建也不会阻塞投稿
> （只是拿不到 role，管理员可以先用 `ADMIN_OPENIDS` 环境变量跑起来）。

### 2.3 shops

| 字段 | 类型 | 说明 |
|---|---|---|
| `_id` | string | 系统生成，被 `dishes.shop_id` 引用 |
| `shop_name` | string | 2–24 字 |
| `address` | string | 2–60 字，地图选点后自动带入，可补门牌 |
| `area` | string | `食堂` / `堕落街` / `校外`（与推荐页距离筛选三档一致） |
| `location` | GeoPoint | `db.Geo.Point(longitude, latitude)`，**注意参数顺序** |
| `latitude` / `longitude` | number | 冗余成数字，导出/排查时不用解 GeoPoint |
| `location_name` | string | 地图选点的地点名，如「三食堂」 |
| `owner_openid` | string | 投稿人 |
| `status` | string | `pending` / `approved` / `rejected` |
| `reject_reason` | string | 驳回原因（展示给投稿人） |
| `created_at` / `reviewed_at` | Date | 提交 / 审核时间 |
| `reviewer_openid` | string | 审核人 |
| `audit` | object | 机审留痕：`{ text, label, needManual, at }` |

### 2.4 dishes（UGC 部分）

| 字段 | 类型 | 取值 / 说明 |
|---|---|---|
| `_id` | string | 系统生成；同时充当推荐引擎的 `id`（吃过记录靠它关联） |
| `dish_name` | string | 2–24 字 |
| `shop_id` | string | → `shops._id` |
| `shop_name` / `area` | string | 冗余，由服务器按 shop_id 回填（**不采信客户端**） |
| `price` | number | 1–999，保留两位小数 |
| `is_spicy` | string | 不辣 / 微辣 / 中辣 / 重辣 |
| `is_meat` | string | 荤 / 素 / 不限 |
| `main_food` | string | 米饭 / 面 / 粉 / 粥 / 不限 |
| `flavor_tags` | string[] | 重口 / 家常 / 下饭 / 汤面（与筛选面板同源） |
| `eat_tags` | string[] | 热乎 / 饱腹（面板显示「管饱」）/ 解馋 / 早餐 / 小吃 / 甜点 / 奶茶 / 烤肉 |
| `meal` | string[] | 早 / 中 / 晚；`[]` = 全天 |
| `allergens` | string[] | 花生 / 鸡蛋 / 奶 / 麸质 / 大豆 / 鱼 / 虾 / 坚果 |
| `note` | string | ≤60 字 |
| `image_urls` | string[] | 1–3 个云存储 fileID（`cloud://…`） |
| `available` | string | 固定 `是`（下架走 status，不删文档） |
| `source` | string | `ugc`（旧菜单没有这个字段） |
| `status` | string | `pending` / `approved` / `rejected` |
| `created_at` / `reviewed_at` / `reviewer_openid` / `reject_reason` | | 同 shops |
| `audit` | object | `{ text, textNote, img: [...], needManual, at }` |

**为什么保留 `allergens`**：原引擎的「过敏原永不放松」是安全底线。
UGC 如果统一写「无」，对花生过敏的同学就可能被推荐含花生的菜。
表单里要求「有就勾」，不勾表示不含；适配层把空数组映射成 `无`。

### 2.5 枚举与「防腐层」

UGC 字段（`is_spicy` 中文枚举）不能直接喂给推荐引擎（要 0–3 数字）。
转换只允许发生在 [dish-adapter.js](../miniprogram/utils/dish-adapter.js)：

| 引擎字段 | 旧菜单（CSV） | UGC 文档 |
|---|---|---|
| `id` | `id` | `_id` |
| `name` | `name` | `dish_name` |
| `stall` | `stall` | `shop_name` |
| `location` | `location` | `area` |
| `spicy` | `0–3` | `SPICY_TO_LEVEL[is_spicy]` |
| `meat` | 荤/素/荤素 | `MEAT_TO_ENGINE[is_meat]`（不限→荤素） |
| `staple` | 饭/面/粉/粥/无 | `MAIN_FOOD_TO_STAPLE[main_food]`（米饭→饭，不限→不限） |
| `tags` | `'a\|b'` | `flavor_tags + eat_tags` |
| `allergens` | `'花生\|奶'` | `allergens.join('\|')`，空 → `无` |
| `image` | 无 | `image_urls[0]` |

引擎里**只认 16 字段模型**，UGC 的 status / 图片 / shop_id 作为附加字段透传。

### 2.6 建议的索引（云开发控制台手动建）

| 集合 | 索引 | 用途 |
|---|---|---|
| `dishes` | `status` + `available`（组合） | 推荐页「已通过 + 在售」查询 |
| `dishes` | `owner_openid` + `created_at` | 我的投稿、限额 |
| `dishes` | `shop_id` + `status` | 审核台、级联下架 |
| `shops` | `status` | 审核台、已通过店铺列表 |
| `shops` | `owner_openid` + `created_at` | 我的投稿、限额 |
| `users` | `_openid` | 身份查询 |
| `records` | `dateKey` | 原有防腻查询 |

---

## 三、云函数 `ugc`

一个云函数、一张路由表（见 [index.js](../cloudfunctions/ugc/index.js)）。
共享同一套「身份 → 权限 → 校验 → 机审 → 落库」管线，避免把审核规则复制多份。

| action | 入参 | 出参 | 权限 |
|---|---|---|---|
| `whoami` | — | `{openid, isAdmin, role}` | 登录即可 |
| `shops` | — | `{shops:[{id,shop_name,address,area}]}`（仅 approved） | 登录即可 |
| `submitShop` | `{shop:{shop_name,address,area,latitude,longitude,location_name}}` | `{shop,status,needManual}` | 登录即可 |
| `submitDish` | `{dish:{shop_id,dish_name,price,is_spicy,…image_urls}}` | `{dish,status,needManual,audit}` | 登录即可；店须 approved 或自己的 |
| `mySubmissions` | — | `{dishes,shops,isAdmin}` | 只返回 `owner_openid=自己` |
| `pendingList` | — | `{shops,dishes}`（含菜品所属店铺状态） | 管理员 |
| `review` | `{collection:'shops'\|'dishes',id,decision,reason}` | `{id,status,cascaded}` | 管理员 |
| `adminStats` | — | `{isAdmin,counts,pendingShops,pendingDishes,openid}` | 登录即可（返回自己的 openid 方便配管理员） |
| `migrate` | — | `{created,backfilled,counts}` | 管理员 |

统一响应：`{ok:true, ...}` 或 `{ok:false, code, message, field?}`。
客户端 [ugc-api.js](../miniprogram/utils/ugc-api.js) 把 `code` 翻成人话。

**限额**：同一 openid 24 小时内最多 10 条（店铺 + 菜品合计），
可用环境变量 `UGC_DAILY_LIMIT` 覆盖。防的是脚本刷库，不是正常用户。

**查重**：同一投稿人 + 同名店铺 / 同店同名菜（pending 或 approved）直接拒绝。

---

## 四、提交链路（时序）

```
发布页 step1 店铺
  ├─ 已有店铺 → 直接拿 shop_id（只列 approved）
  └─ 新建店铺 → wx.chooseLocation（地址 + 经纬度）
        → 云函数 submitShop
            → validate（服务端再校验一遍）
            → 限额 / 查重
            → msgSecCheck（店名 + 地址）
            → risky ？拒绝（不落库） : 写 shops(status=pending)
        ← shop_id

发布页 step2 菜品
  ├─ 表单：名称/价格/图片/辣度/荤素/主食/风味/吃法/时段/过敏原/备注
  └─ 提交时：
       wx.chooseMedia → compressImage(70 → 40) → 每张压到 ≤1MB
       → wx.cloud.uploadFile → fileID[]
       → 云函数 submitDish
           → validate（含 fileID 必须 cloud:// 开头）
           → 店铺可用性 / 限额 / 查重
           → msgSecCheck（菜名/标签 / 备注）
           → imgSecCheck（逐张下载 → 检测）
           → risky ？删除已传图片并拒绝 : 写 dishes(status=pending)
       ← dish_id（pending）

管理员审核台
  → pendingList（店铺 + 菜品）
  → review(approved / rejected)
      ├─ 菜品通过前：所属店铺必须 approved
      └─ 店铺驳回时：级联把该店 approved 的菜品改为 rejected
```

---

## 五、内容安全

### 5.1 调用位置

**只在云函数里调**。客户端直调会暴露密钥，也绕过审核。
`cloudfunctions/ugc/config.json` 声明了 openapi 权限：

```json
{ "permissions": { "openapi": ["security.msgSecCheck", "security.imgSecCheck"] } }
```

### 5.2 文本：`msgSecCheck` v2

- 参数：`content` / `version: 2` / `scene`（1 资料，2 评论）/ `openid`
- 结果：`result.suggest` = `pass` / `review` / `risky`
- 处置：
  - `risky` → 拦截提交，返回 `CONTENT_RISKY`
  - `review` → 允许提交，标记 `needManual`，审核台重点看
  - 接口报错 / 返回体异常 → `manual`，**绝不默认 pass**

### 5.3 图片：`imgSecCheck`

- 单张 ≤ **1MB**，超了接口必报错 → 客户端压缩，服务端超限则转人工
- 流程：`cloud.downloadFile(fileID)` → Buffer → `imgSecCheck({media:{contentType,value}})`
- `errcode = 0` 通过；`87014` 违规；其它 → 人工
- 违规时 `cloud.deleteFile()` 删掉已上传图片，避免违规内容留在云存储

### 5.4 为什么「机审通过」不等于「上线」

谐音店名、图里的二维码/联系方式、擦边但不违规的图，机审都可能给 `pass`。
微信要求 UGC 有审核机制，平台责任在人审。所以状态机是：

```
提交 → pending → 管理员通过 → approved → 进入推荐池
                └ 管理员驳回 → rejected（附原因，展示给投稿人）
```

`audit` 字段只做留痕，不参与「是否可以上线」的判断。

---

## 六、审核状态机

```
                 ┌────────── 通过 ──────────┐
pending ─────────┤                          ├── approved
                 └────────── 驳回 ──────────┘        │
                                                     │ 下架/驳回
                                                     ▼
                                                  rejected
                                                     │ 纠正误判
                                                     └── approved
```

规则（[rules.js](../cloudfunctions/ugc/lib/rules.js) 的 `nextReviewState`）：

- pending → approved / rejected
- approved → rejected（下架）
- rejected → approved（纠正误判）
- 同状态重复审核 → `NO_CHANGE`（防抖，避免重复点）
- **菜品 approved 的前置条件**：所属店铺必须 approved
- **店铺 rejected 的级联**：该店名下 approved **和 pending** 的菜品一起改为 rejected
  （已通过的菜不能悬空；待审的菜也永远等不到通过的那天，只会堆在审核台）
- 重新通过店铺**不会**自动恢复菜品，需逐条复核，避免把旧内容悄悄放回线上

---

## 七、前端页面

### 7.1 入口

| 入口 | 位置 | 文件 |
|---|---|---|
| 悬浮「投稿 ＋」 | 首页右下角（固定定位） | [index.wxml](../miniprogram/pages/index/index.wxml) |
| 我的投稿 | 首页底部文字链 | [my](../miniprogram/pages/my/my.js) |
| 内容审核台 | 我的投稿（仅管理员显示）/ 管理员页 | [review](../miniprogram/pages/review/review.js) |

### 7.2 发布页（三步）

- **第 1 步 店铺**：新建 / 已有店铺二选一。
  新建必填店名、片区、地图选点、地址；`wx.chooseLocation` 返回 `name/address/latitude/longitude`。
  提交后立刻拿到 `shop_id`，进入第 2 步。
- **第 2 步 菜品**：名称、价格、1–3 张图、辣度/荤素/主食单选，
  风味/吃法/时段/过敏原多选，备注。
- **第 3 步 确认**：摘要 + 投稿承诺勾选 + 提交。
- 图片在**提交时**统一上传（选完就传会在云存储里留孤儿文件），
  显示「上传图片 1/3」「正在做内容安全检测…」。
- 云开发未配置时页面直接给硬提示，表单不出现，避免用户白填。

### 7.3 图片压缩

```
wx.chooseMedia({sizeType:['compressed']})
  → wx.compressImage({quality:70})
  → wx.getFileInfo() > 1MB ? compressImage({quality:40}) : 原样
  → 提交时 wx.cloud.uploadFile({cloudPath:'ugc/...jpg'})
```

### 7.4 地图选点与隐私声明

`wx.chooseLocation` 属于隐私接口，**必须**在 `app.json` 声明
（本项目已加）：

```json
"requiredPrivateInfos": ["chooseLocation"],
"permission": {
  "scope.userLocation": { "desc": "用于选择店铺位置，之后可按距离推荐附近的美食" }
}
```

同时要在小程序后台「设置 → 服务内容声明 → 用户隐私保护指引」里勾选
**位置信息**、**相册**、**摄像头**（`chooseMedia` 用到后两者）。
没勾选时真机会弹「隐私接口权限被收回」类错误，选点直接失败。

---

## 八、读取链路与旧数据兼容

`utils/dishes.js` 的云端读取变成两条查询合并：

1. `where({available:'是', status:'approved'})` —— 新模型 / 已迁移旧菜单
2. `where({available:'是', status:_.exists(false)})` —— 还没迁移的旧菜单
3. 两条都空 → 全量取 `available=是` 再在 JS 里过滤（兼容不支持 `exists` 的旧基础库）

三条结果都会过 `dish-adapter` + `isVisible`（`status` 缺失视为 approved）。
推荐引擎再加一层硬过滤：`status` 非 approved 直接 `unapproved` 排除 —— 纵深防御，
防止缓存/测试/未来新入口绕过读取层。

**为什么必须迁移**：迁移后查询只剩「status=approved」一条路径，行为最可预期。
管理员页「UGC 共建 → 迁移旧菜单 / 初始化 UGC 集合」执行一次即可（幂等）。
未迁移时推荐页底部会显示「含未迁移旧数据」，不是故障。

**缓存**：仍是 30 分钟 + 会话内存；审核通过后审核台会调用 `dishes.clearCache()`，
但其他用户要等缓存过期或下拉刷新才看到新菜。这是有意的（避免每次进页都打云函数）。

---

## 九、部署清单（从零到能投稿）

> 前置：正式 AppID + 已开通云开发（测试号不支持云开发）。

1. **填环境 ID**：`miniprogram/config/cloud.js` → `envId`
2. **建 5 个集合**：`dishes` / `shops` / `users` / `tastes` / `records`
   - 管理员页点「一键创建全部集合」，或部署 `initDb` 后点按钮
3. **设集合权限**（控制台 → 集合 → 权限设置）：

   | 集合 | 权限 |
   |---|---|
   | `dishes` | **所有用户可读，仅创建者可读写**（推荐页要直读） |
   | `shops` | 仅创建者可读写（客户端只通过云函数读 approved） |
   | `users` | 仅创建者可读写（含 openid，必须锁） |
   | `tastes` / `records` | 仅创建者可读写 |

   **云存储权限**（控制台 → 存储 → 权限设置）：设为「所有用户可读，仅创建者可读写」。
   否则 A 投稿的菜品图，B 在推荐页只能看到裂图 —— fileID 能拿到，文件读不了。

4. **部署云函数**：右键 `cloudfunctions/ugc` →「上传并部署：云端安装依赖」
   - `config.json` 的 openapi 权限会随部署生效
   - 再部署一次 `cloudfunctions/initDb`（可选）
   - 云函数默认超时 3s 对「3 张图逐张机审」偏紧，建议在函数配置里调到 **10–20s**
5. **配置管理员**：
   - 进一次「首页 → 管理员 · 环境与自检」，UGC 卡片会显示你的 openid
   - 云开发控制台 → 云函数 → `ugc` → 配置 → 环境变量：
     `ADMIN_OPENIDS = 你的openid`（多个用逗号分隔）
   - 或在 `users` 集合把自己的 `role` 改成 `admin`
6. **迁移旧菜单**：管理员页 →「迁移旧菜单 / 初始化 UGC 集合」
   （给没有 status 的旧菜品补 `approved`，并确保 users/shops 存在）
7. **建索引**：按 2.6 的表在控制台建（数据量小可以先不建，但推荐页查询会全表扫）
8. **隐私声明**：后台勾选位置信息 / 相册 / 摄像头；`app.json` 已声明 `chooseLocation`
9. **编译小程序**，按第十节验收
10. **（可选）内容安全接口配额**：按量计费，个人主体有免费额度；
    单次提交最多 2 次文本 + 3 次图片检测
11. **提审前**：准备 UGC 相关说明（审核机制、举报入口规划），见第十二节

---

## 十、测试与验收

### 10.1 离线测试（不需要开发者工具）

```bash
node tools/static_check.js      # 静态检查（7 个页面 + 新增页面四件套 / handler / WXSS 变量）
node tools/test_recommend.js    # 引擎 101 条
node tools/test_page_flow.js    # 页面流程 145 条（含 UGC 入口降级与发布页校验）
node tools/test_ugc.js          # UGC 102 条（契约一致性 / 校验 / 适配 / 引擎闸门 / 机审规则）
node tools/test_ugc_cloud.js    # 云函数 76 条（内存 DB + 假 openapi，提交→机审→审核→级联→迁移）
py   tools/test_extract_menu.py # 菜单提取管线（原有）
```

两条最关键的回归：

- **前后端词表逐项比对**：`utils/ugc.js` 与 `cloudfunctions/ugc/lib/validate.js`
  的枚举/上限不一致会直接失败（两份代码物理隔离，只能靠断言防漂移）。
- **UGC 声明含花生 → 花生过敏用户推不到**：守住原来「过敏原永不放松」的安全底线。

`test_ugc_cloud.js` 用一个内存版云开发 SDK 替身真跑 `exports.main`，
覆盖「违规文本/图片拦截后删图」「菜品必须先过店铺」「店铺驳回级联下架」
「迁移幂等」这些只有把云函数跑起来才看得见的编排逻辑。

### 10.2 手工验收清单（真机/开发者工具）

- [ ] 首页右下角有「投稿 ＋」，点击进发布页
- [ ] 未配云开发时，发布页显示硬提示、不出现表单
- [ ] 新建店铺：不选地图点无法下一步；选点后地址自动带入
- [ ] 提交店铺后进入第 2 步，顶部显示店铺名与「待审核」
- [ ] 选图 3 张：第 4 张被拒；提交时显示上传进度
- [ ] 提交菜品成功 → 结果页「已提交，等审核」→ 我的投稿能看到 pending
- [ ] 推荐页搜不到刚投的菜（status 未通过）
- [ ] 管理员进审核台，先通过店铺，再通过菜品
- [ ] 通过后下拉刷新推荐页（或等 30 分钟缓存），能看到该菜与投稿图
- [ ] 驳回菜品时填原因 → 我的投稿显示「已驳回 + 原因」
- [ ] 驳回店铺 → 该店已通过的菜一起从推荐池消失
- [ ] 非管理员手输 `/pages/review/review` → 显示「需要管理员权限」，并给出自己的 openid

---

## 十一、已知边界与后续

| 事项 | 现状 | 后续建议 |
|---|---|---|
| 编辑已通过投稿 | 不支持 | 做「编辑 → 重新进 pending」，保留 id |
| 删除 | 不支持 | 软删除 `deleted_at`，审核台可恢复 |
| 举报 | 未做 | 推荐卡片加「举报」入口 + `reports` 集合，举报后自动下架待复核 |
| 分页 | 待审最多 50 条/类，我的投稿最多 100 条 | 游标分页 |
| 图片审核 | 同步 `imgSecCheck`（≤1MB） | 换 `mediaCheckAsync` + 回调，支持大图/视频，异步出结果 |
| pending 可见性 | `dishes` 公开读，pending 文档理论上可被构造查询读到 | 拆 `submissions` 集合（锁定）→ 审核通过再复制进 `dishes`；或推荐页改走云函数读 |
| 管理员误操作 | 二次确认 + 状态机幂等 | 审核留痕已存 reviewer/openid，可加操作日志 |
| 多人同时审核 | 后写覆盖 | 加 `version` 乐观锁或 `where status=pending` 条件更新 |
| 店名修改 | 不支持 | 店名修改后把该店菜品重置为 pending 重审 |
| 图片存储成本 | 驳回/违规会删，用户放弃上传的会残留 | 定时任务清理 7 天未引用的 `ugc/` 文件 |

---

## 十二、合规清单（提审前逐条过）

- [x] 文本机审：`security.msgSecCheck` v2，云函数内调用
- [x] 图片机审：`security.imgSecCheck`，云函数内调用；违规图删除
- [x] 机审失败不默认放行（manual → 人审）
- [x] 人工审核后台：管理员审核台（通过 / 驳回 + 原因）
- [x] 只有 `approved` 进入推荐池（读取层 + 引擎双层）
- [ ] 举报入口（计划中，见第十一节）
- [ ] 用户协议 / 社区规范页面（建议提审前补一个静态页）
- [ ] 隐私保护指引勾选：位置信息 / 相册 / 摄像头
- [ ] 类目选择：仍为「工具」，不选「餐饮」（个人主体办不下食品经营许可证）
- [ ] 未成年人保护：当前不涉及付费/社交，无需额外声明
