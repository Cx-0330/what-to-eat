# 今天吃森么 · 校园版

> **命名说明（重要）**：微信后台注册名是 **`今天吃森么l`**（末尾小写 `l`，为了规避微信「不能与已有小程序重名」的硬规则）；小程序**界面里显示的标题是 `今天吃森么`，不带 `l`**——带 `l` 看起来像手滑。这两个名字是刻意分开的，详见 [docs/01 第 2.1 节](docs/01-注册通道.md)。

在校学生「每天吃什么」决策小程序。个人主体、几十人自用、零服务器成本。

**技术栈（已定）**：纯原生小程序（WXML/WXSS/JS，零第三方组件依赖） + 微信云开发（云数据库 + 云函数）。

**主题**：408 工作台同款深色（`#141619` 页底 / `#222529` 卡面 / `#a2d332` 霓虹黄绿 / `#e3e5e6` 雾白正文）。见 [docs/05](docs/05-主题色-408深色.md)。

**当前主流程（第 7 模块）**：首页点「今天吃森么」→ **筛选标签页**挑 8 组当次条件（哪一餐/距离/预算/辣度/荤素/主食/风味/吃法，可不选）→ 推荐页出 1 主推 + 2 备选。已取消「前置 5 题口味问卷」，用户不必一进来就答题。见 [docs/11](docs/11-先选标签再出结果.md)。

**UGC 共建（2026-12 新增）**：首页右下角「投稿 ＋」→ 店铺（地图选点）→ 菜品（图片/标签）→ 确认提交；
云端 `pending` → 内容安全机审 → 管理员审核台人工通过 → 才进入推荐池。
只有一个 `approved` 的菜会被推荐；店铺驳回会级联下架其菜品。见 [docs/13](docs/13-UGC用户共建.md)。

---

## 现在有什么

| 文件 | 作用 |
|---|---|
| [docs/01-注册通道.md](docs/01-注册通道.md) | 从零到同学能扫码用的 9 步全流程，含名称字数规则、耗时、费用、材料、避坑点 |
| [docs/02-菜单字段说明.md](docs/02-菜单字段说明.md) | 16 个字段定义、标签词表、6 条录入规则、导入步骤 |
| [docs/03-项目骨架与云开发.md](docs/03-项目骨架与云开发.md) | **第 2 模块**：建项目、云开发初始化、建集合、权限、导入、真机预览、报错对照表 |
| [docs/04-口味设置页.md](docs/04-口味设置页.md) | **第 3 模块**：5 题冷启动问卷的设计逻辑、数据契约、验证记录 |
| [docs/05-主题色-408深色.md](docs/05-主题色-408深色.md) | **主题色**：408 工作台同款深色的真实色值来源、映射、对比度实测 |
| [docs/06-一键推荐页.md](docs/06-一键推荐页.md) | **第 4 模块**：推荐算法（硬过滤/打分/逐层放松）、页面流程、50+30 条测试、本轮抓到的 4 个真 bug |
| [docs/07-本次筛选.md](docs/07-本次筛选.md) | **第 5 模块**：现场筛选（预算/辣度/荤素/主食）、为何永不被放松、测试 |
| [docs/08-筛选扩容.md](docs/08-筛选扩容.md) | **筛选扩容（历史）**：曾新增热量/场景标签/楼层，后按需求移除 |
| [docs/09-筛选聚焦风味.md](docs/09-筛选聚焦风味.md) | **筛选最终版（历史）**：移除楼层与热量，聚焦风味（后增餐段/距离，现为 8 组） |
| [docs/10-首页精简与动效.md](docs/10-首页精简与动效.md) | **第 6 模块**：首页 UI 精简、自检项搬到管理员页、全局配置化动效 |
| [docs/11-先选标签再出结果.md](docs/11-先选标签再出结果.md) | **第 7 模块**：取消前置口味问卷，改为首页 → 筛选标签页 → 推荐页；筛选选项单一真源 |
| [docs/12-菜单录屏提取插件.md](docs/12-菜单录屏提取插件.md) | 录屏 MP4 → 字段化 CSV（实测 16/16） |
| [docs/13-UGC用户共建.md](docs/13-UGC用户共建.md) | **第 8 模块**：投稿 / 云端三表 / 地图选点 / 图片压缩 / 内容安全 / 审核台 / 部署清单 |
| [miniprogram/](miniprogram/) | 小程序源码。流程：首页（极简 + 投稿 FAB）→ `pages/pick`（选标签）→ `pages/recommend`（出结果）；`pages/publish` 投稿 · `pages/my` 我的投稿 · `pages/review` 审核台 · `pages/admin` 管理员自检 |
| [miniprogram/utils/filter-options.js](miniprogram/utils/filter-options.js) | **筛选选项单一真源**：8 组词表 + 视图构建 + narrow 序列化/反序列化，pick 页与推荐页共用 |
| [miniprogram/utils/recommend.js](miniprogram/utils/recommend.js) | **推荐引擎**：纯函数，一行 wx 都不碰，可在 Node 里直接跑测试 |
| [miniprogram/utils/store.js](miniprogram/utils/store.js) | 口味档案存储层：云开发优先、本地兜底、脏数据清洗 |
| [miniprogram/utils/records.js](miniprogram/utils/records.js) | 吃过记录存储层：防腻算法的数据来源，反馈不存在时自动补插 |
| [miniprogram/utils/dishes.js](miniprogram/utils/dishes.js) | 菜品库读取：云数据库 → 本地缓存 → 内置兜底 |
| [miniprogram/utils/demo-dishes.js](miniprogram/utils/demo-dishes.js) | 内置兜底菜品，**由 CSV 机械生成，勿手改** |
| [miniprogram/utils/dish-adapter.js](miniprogram/utils/dish-adapter.js) | **UGC→引擎防腐层**：新字段统一转成 16 字段模型，引擎不受影响 |
| [miniprogram/utils/ugc.js](miniprogram/utils/ugc.js) | 投稿字段契约：枚举 / 校验 / 载荷构建（与云函数 validate 同构，测试比对） |
| [miniprogram/utils/upload.js](miniprogram/utils/upload.js) | 图片选择 / 压缩到 1MB 内 / 上传云存储 |
| [miniprogram/utils/ugc-api.js](miniprogram/utils/ugc-api.js) | 云函数 `ugc` 的客户端封装与错误文案 |
| [cloudfunctions/ugc/](cloudfunctions/ugc/index.js) | 云函数：投稿 / 内容安全机审 / 审核 / 迁移（一个函数一张路由表） |
| [cloudfunctions/initDb/](cloudfunctions/initDb/index.js) | 云函数：一键创建 5 个集合 |
| [cloudfunctions/resetDishes/](cloudfunctions/resetDishes/index.js) | 云函数：删掉 `dishes` 里的旧菜单（`legacy` 只删旧示例 d0xx，`all` 清空），换菜单前跑一次 |
| [data/菜单模板.csv](data/菜单模板.csv) | **真实菜单**：20 家商家 25 道在售（食堂 1 / 堕落街 22 / 校外 2），另有 3 行 `available=否` 停售留档 |
| [data/dishes-template.csv](data/dishes-template.csv) | 3 行最小示例，用来看字段长什么样 |
| [tools/fixtures/菜单测试集.csv](tools/fixtures/菜单测试集.csv) | **测试专用** 40 条固定数据（全餐段/全价位/含辛辣与停售），算法测试读它，不读真实菜单 |
| [data/avatar/](data/avatar/README.md) | **小程序头像**：144×144 PNG 三版，透明底首选（已抠图去背景） |
| [tools/check_menu.py](tools/check_menu.py) | 菜单导入前本地校验，纯标准库，不联网不装包 |
| [tools/extract_menu.py](tools/extract_menu.py) | **菜单录屏 → 菜品库**：商家电子菜单录屏 MP4 提取成 16 字段 CSV 草稿（见 [docs/12](docs/12-菜单录屏提取插件.md)） |
| [tools/menu_extract/](tools/menu_extract/) | 提取管线五模块：抽帧去重 / RapidOCR / 价格锚版面重组 / 多帧归并 / 字段推断 |
| [tools/test_extract_menu.py](tools/test_extract_menu.py) | 提取管线回归测试（36 条断言，锁死开发中踩过的 6 个真 bug，不需要视频） |
| [plugin/menu-extract/](plugin/menu-extract/) | DSH 侧边栏插件「菜单提取」：上传 MP4、跑管线、看证据帧、导出 CSV |
| [tools/static_check.js](tools/static_check.js) | 小程序静态检查：JSON/JS/WXML/WXSS/变量/handler 绑定，不依赖开发者工具 |
| [tools/test_recommend.js](tools/test_recommend.js) | 推荐引擎离线测试（98 条断言，含防腻、逐层放松、现场筛选零放松） |
| [tools/test_page_flow.js](tools/test_page_flow.js) | 页面流程模拟（131 条断言：推荐页 + 管理员自检 + 菜品来源/清缓存 + 首页精简 + 动效 + pick 页 + 参数链路 + 明确选「不限」回归 + 重辣档，mock 掉 wx 真跑） |
| [tools/lib/menu-csv.js](tools/lib/menu-csv.js) | 测试共用 CSV 读取口径（支持引号包裹），两个测试文件都走它，避免解析分叉 |
| [tools/gen_demo_dishes.js](tools/gen_demo_dishes.js) | 由 CSV 生成内置兜底菜品，改完 CSV 重跑即可 |
| [tools/make_avatar.py](tools/make_avatar.py) | 头像生成器（换图可重跑；Pillow 仅离线出图，不进小程序运行时） |

---

## 下一步做什么（按顺序，一步一验收）

| # | 任务 | 状态 |
|---|---|---|
| 1 | 数据模型 + 菜单录入模板 | ✅ **已完成** |
| 2 | 小程序骨架 + 云开发初始化 | ✅ **已完成**（[docs/03](docs/03-项目骨架与云开发.md)） |
| 3 | 口味设置页（5 题冷启动） | ⚠️ **已被第 7 模块取代**：前置问卷取消，改为当次选标签（文件保留，见 [docs/11](docs/11-先选标签再出结果.md)） |
| 4 | 一键推荐页（1 主 2 备 + 换一个） | ✅ **已完成**（[docs/06](docs/06-一键推荐页.md)） |
| 5 | 本次筛选（预算/辣度/荤素/主食）+ 防腻去重 | ✅ **已完成**（[docs/07](docs/07-本次筛选.md)，等你验收） |
| 7 | 首页精简 + 管理员页 + 动效 | ✅ **已完成**（[docs/10](docs/10-首页精简与动效.md)） |
| 8 | 先选标签再出结果（新第二页） | ✅ **已完成**（[docs/11](docs/11-先选标签再出结果.md)） |
| 9 | **商家菜单录屏 → 菜品库提取插件** | ✅ **已完成**（[docs/12](docs/12-菜单录屏提取插件.md)），实测 16/16 道菜 |
| 10 | **用户共建（UGC）+ 内容安全 + 审核台** | ✅ **已完成**（[docs/13](docs/13-UGC用户共建.md)） |
| 11 | 备案 → 审核 → 发布 | ⬜ 与你并行推进 |

---

## 快速开始

### 0. 建项目时不要用「测试号」

官方明确：**测试号不支持云开发**，开发者工具里「云开发」按钮会直接变灰。必须用正式 AppID。
详见 [docs/03 第一节](docs/03-项目骨架与云开发.md)。

### 1. 填 AppID 和环境 ID

- [project.config.json](project.config.json) 里的 `appid`
- [miniprogram/config/cloud.js](miniprogram/config/cloud.js) 里的 `envId`（是**环境 ID**，不是环境名称）

> `envId` 没填也能完整跑通：存储层和菜品库都是「云开发优先、本地兜底」。
> 推荐页底部会明确显示当前数据来源，不会假装是云端数据。

### 2. 校验菜单数据

本机 `python` 是 Windows 商店占位程序，用 **`py`**（Python 3.13）：

```bash
py tools/check_menu.py data/菜单模板.csv
```

通过时输出 `[通过] 数据结构合法，可以导入云开发了。`，退出码 0。

改完 CSV 之后，同步更新内置兜底数据：

```bash
node tools/gen_demo_dishes.js
```

### 3. 建集合 → 设权限 → 导入菜单 → 看自检

从首页底部的「管理员 · 环境与自检」进入，四项自检全绿即完成。完整步骤见 [docs/03](docs/03-项目骨架与云开发.md)。

### 3.5 开启 UGC 投稿（可选，但要让同学投稿就必须做）

1. 部署 `cloudfunctions/ugc`（右键 →「上传并部署：云端安装依赖」）
2. 集合权限：`dishes` = 所有用户可读、仅创建者可读写；`shops`/`users` = 仅创建者可读写
3. 管理员页 UGC 卡片显示你的 openid → 云函数 `ugc` 环境变量 `ADMIN_OPENIDS` 填它
4. 管理员页点「迁移旧菜单 / 初始化 UGC 集合」，给旧菜单补 `status=approved`
5. 真机验收：投稿 → 审核台通过 → 推荐页下拉刷新能看到

完整清单（含隐私声明、索引、常见报错）见 [docs/13](docs/13-UGC用户共建.md) 第九节。

> **换菜单（整体覆盖）**：先去云开发控制台把 `dishes` 集合**清空**，再导入新 CSV ——
> Upsert 只按 id 更新，**不会删旧行**。导入后推荐页底部「数据来源」应显示「云数据库」；
> 还显示旧菜就按 [docs/02 第七节](docs/02-菜单字段说明.md) 的三行排查表走一遍。

### 4. 开发期自检（不需要打开开发者工具）

```bash
node tools/static_check.js      # 静态检查：JSON/JS/WXML/WXSS/handler
node tools/test_recommend.js    # 推荐引擎 101 条断言
node tools/test_page_flow.js    # 页面流程 145 条断言
node tools/test_ugc.js          # UGC 102 条断言（契约/校验/适配/审核规则）
node tools/test_ugc_cloud.js    # 云函数 76 条端到端断言（内存 DB + 假 openapi）
```

五个都退出码 0，说明代码层面没问题，可以安心编译。

---

## 数据模型（5 个集合）

```
dishes    菜品库（旧菜单 16 字段 + UGC 新字段，靠 status 区分是否上线）
shops     店铺（UGC）：shop_name / address / location(GeoPoint) / owner_openid / status
users     用户：_openid / nickname / avatar_url / role(user|admin)
tastes    用户口味档案：喜欢标签[] / 忌口[] / 预算档 / 辣度上限
records   吃过记录：dishId / dateKey / meal / feedback(👍👎)
```

**审核状态是菜品上线的唯一开关**：`pending`（用户刚提交）/ `approved`（可被推荐）/
`rejected`（驳回，带原因）。旧菜单没有 `status`，读取时视为已通过，管理员页可一键迁移。

**UGC 字段与引擎的边界**：用户投稿的 `is_spicy`（中文枚举）、`is_meat`、`main_food`、
`flavor_tags`/`eat_tags` 不会直接进推荐引擎；全部由
[dish-adapter.js](miniprogram/utils/dish-adapter.js) 转成引擎的 16 字段模型。
这样引擎的纯函数测试不需要知道 UGC 的存在。

`dishes.id` 是关联主键 —— **改名不改 id**，否则 `records` 里的历史全断，防腻算法失效。

**距离分类**：`location` 只取 `食堂` / `堕落街` / `校外` 三档，商家名放 `stall`（防腻按 `stall` 扣分）。
当前 [data/菜单模板.csv](data/菜单模板.csv) 是 20 家商家 **25 道在售**（**食堂 1 / 堕落街 22 / 校外 2**，三档都有数据了），
另有 3 行 `available=否` 停售留档（见下）；
以后加商家照同一套值填，别写「2楼东侧」这类楼层文本（那是旧示例数据，已被整体覆盖）。

> **合并菜品不删行**：麦当劳的汉堡包/薯条/可乐/炸鸡已合并为 `d103 汉堡套餐`，
> 原来三条改成 `available=否` 并留在 CSV 里 —— 吃过记录按 id 关联，删行会让历史
> 记录指向不存在的菜（规则见 [docs/02](docs/02-菜单字段说明.md) 第三节）。

**筛选面板的标签口径**（2026-11-13 起）：只列当前菜单里**真实出现**的标签 ——
风味 `重口/家常/下饭/汤面`，吃法 `热乎/管饱/解馋/早餐/小吃/甜点/奶茶/烤肉`（小吃/甜点/奶茶/烤肉
为 2026-11-13 新增的场景标签）。原来的 `清淡/重辣/酸甜/凉菜/低卡/减脂`
菜单里一道都没有，已经移除（选了永远 0 命中，像推荐坏了）。
预算档位也从 20 元封顶扩到 **8/10/15/20/25/30/40/70/100**（69 元自助、100 元烧烤以前点不到档位）。
改词表只改 [miniprogram/utils/filter-options.js](miniprogram/utils/filter-options.js) 一处，pick 页与推荐面板共用。

**距离筛选**（2026-11-19 新增）：`location` 三档（食堂/堕落街/校外）也可在 pick 页
「在哪个片区」组与推荐面板勾选，默认全不勾 = 不限距离。它和已移除的「楼层」不同——
楼层和食物风味无关，距离档却直接决定「走不走得动」，是学生真实决策的一环。

**pick 页计数口径**（2026-11-14 修）：按「项」计——多选组勾几个算几个，默认勾着的「午餐+晚餐」也是真实勾选（初始显示 **2 项已选**）；单选组点过（含「不限」）算 1 项。「0 项已选」只代表全不勾（= 全时段），所见即所选。

**餐段语义**（2026-11-13 起，重要变更）：**不再按钟点自动过滤**——凌晨打开也能看到
全部在售菜品，早餐菜晚上同样可选。餐段变成 pick 页第一组「哪一餐」多选 tag
（`早餐 / 午餐 / 晚餐`），**默认勾「午餐+晚餐」**（2026-11-13 本人指定）；
勾「早餐」才会把米线/煎饼果子/牛肉面这类早餐档拉进来；**全不勾 = 全时段**。
推荐页面板顶部同样有这组 tag。引擎侧：`narrow.meals` 多选过滤，`RELAX_TIERS`
里的 `'meal'` 放松层已移除（用户勾的餐段是本次筛选，永不放松）。

**注意多值字段的类型**：云端 CSV 导入后，`tags` / `meal` / `allergens` 是字符串 `'重口|下饭'`，**不是数组**。引擎里的 `parseMulti()` 两种都吃，但兜底数据也保持字符串，保证两条路径行为一致。

### 打分逻辑（第 4 步已实现，见 docs/06）

```
score = 口味标签匹配(W.LIKE=2.4)
      - 近7天吃过同一道菜(W.RECENT_SAME_DISH=3.2)   ← 扣得分比加分高，防腻优先
      - 近7天同档口连吃(W.RECENT_SAME_STALL=1.4×次数)
      + 菜品基础权重偏离(W.WEIGHT_BIAS)
      + 随机扰动(W.RANDOM=0.9)                      ← 保证「换一个」每次不同

硬过滤（命中直接排除，不减分）：
  忌口/过敏原命中  |  辣度 > 上限  |  价格 > 预算  |  餐段不含  |  距离不符  |  available=否
```

筛空时按「反向口味 → 预算 → 主食 → 辣度 → 餐段」逐层放松，**过敏原永不放松**，且放宽时页面明确显示放宽了什么。

### 现场筛选（第 5 步已实现，见 docs/07）

推荐页上的「本次筛选」（预算 / 辣度 / 荤素 / 主食）**永不放松**——它是用户当场点的条件，
被悄悄放宽等于没听他的话。筛空时如实显示「没有符合条件的菜」+ 一键「清除筛选」。

**值域陷阱（两轮都栽在这上面）**：`0` 是有效值（「不辣」「0 元不限」），`null` 表示「没设」，
但 `Number(null) === 0`。任何 `Number()` 或 truthy 判断都会把「不限」误判成「0」。

---

## 两个不可逆的决定（已经定了，别再犹豫）

1. **类目选「工具」，不选「餐饮」** —— 餐饮类目要《食品经营许可证》，个人主体办不下来。
2. **不用跨端框架**（uni-app / Taro）—— 只投微信一个平台，框架带来的只有编译期问题，没有收益。等真要出 H5 版再评估。
