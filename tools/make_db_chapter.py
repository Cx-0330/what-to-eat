# -*- coding: utf-8 -*-
"""
《今天吃森么》答辩文档 —— 「数据库设计」章节（独立成册版）

为什么单独出一个：
  主答辩文档 _defense_body.py 的 4.3 节只有 3 张表（集合表 + dishes 字段表 + E-R 草图），
  答辩时被问到「tastes / records 的字段是什么」「权限怎么控」「换菜单为什么不会丢数据」
  就答不出来了。本脚本把数据库设计扩成可独立讲解的完整章节：
    5.1 设计目标与约束      5.2 选型论证        5.3 概念设计（E-R）
    5.4 逻辑设计（三集合）  5.5 物理设计（索引/分页/编码）
    5.6 数据完整性设计      5.7 安全与权限设计  5.8 数据生命周期
    5.9 关键设计决策        5.10 设计特点小结

数据来源（全部核实自真实代码，不臆造）：
  · dishes 字段：data/菜单模板.csv 表头 = 15 列（不是 16 —— 主文档此处有误，本册已订正）
  · tastes 字段：miniprogram/utils/store.js 的 DEFAULT_PROFILE / VOCAB
  · records 字段：miniprogram/utils/records.js 的 makeRecord / addRecord
  · 权限：docs/02 §5.1；分页 20 条：utils/dishes.js；缓存 30 分钟：dishes.js CACHE_TTL
  · 云函数：cloudfunctions/initDb、resetDishes

排版复用 make_defense_doc.py 的工具函数，保证与主文档视觉一致。

用法: py tools/make_db_chapter.py
"""
from __future__ import annotations

import os
import sys

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Cm, Pt

# 复用主文档的排版工具（同一套字体/表格/标题样式，视觉统一）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_defense_doc import (          # noqa: E402
    ACCENT, BODY_FONT, GREY, HEAD_FONT, INK, MONO,
    add_page_number_footer, bullet, code_block, h1, h2, h3, para, set_cn_font, table,
)

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(OUT_DIR, "今天吃森么-数据库设计章节.docx")


# ═══════════════════════════════════════════════ 第 5 章
def build(doc):
    h1(doc, "数据库设计")

    # ─────────────────────────────── 5.1 设计目标与约束
    h2(doc, "5.1　设计目标与约束")
    para(doc, "本项目的数据库承担三类职责：存储菜品主数据、存储用户长期口味偏好、"
              "存储吃饭历史以支撑防腻算法。三者数据量与更新频率差异极大——菜品是"
              "低频批量维护（换季/换菜单），口味档案是一次性写入后偶尔修改，"
              "吃过记录则是每次点「就吃这个」就新增一条。设计据此分层，"
              "而不是用一张大表承载全部。", first_line=True)
    para(doc, "受以下四条客观约束限定，本设计不做过度建模：", first_line=True, space_before=6)
    bullet(doc, "个人主体、零服务器预算：不采购数据库实例，全部运行在微信云开发的"
                "免费额度内，因此放弃需要独立运维的关系型数据库。")
    bullet(doc, "使用规模为校内数十人：并发量与数据量都在千级以内，"
                "不需要分库分表、读写分离等水平扩展设计。")
    bullet(doc, "客户端直连数据库：小程序通过官方 SDK 直接读写云数据库，"
                "没有中间业务服务器，因此关联查询能力受限，设计上避免复杂 JOIN。")
    bullet(doc, "菜单数据由电子表格维护：录入端是 Excel / WPS，"
                "因此数据结构必须能用 CSV 无损表达，不能依赖嵌套对象或自增外键。")

    # ─────────────────────────────── 5.2 选型论证
    h2(doc, "5.2　数据库选型论证")
    para(doc, "选型结论为「微信云开发云数据库（文档型）」，与三种备选方案对比如下：",
         first_line=True)
    table(doc,
          ["方案", "优势", "在本项目中的问题", "结论"],
          [
              ["微信云开发\n云数据库", "与小程序同源，客户端直连；\n免运维、免备案；\n免费额度足够",
               "文档型，关联查询弱；\n客户端查询单次上限 20 条", "采用"],
              ["自建 MySQL\n（云服务器）", "关系模型完整，\n支持复杂 JOIN 与事务",
               "需购买服务器与数据库实例；\n需自建 API 层并处理鉴权；\n"
               "个人主体备案与成本都不划算", "不采用\n（成本过高）"],
              ["本地 Storage\n（纯端内）", "零成本、零依赖，\n离线可用",
               "数据只存在单台设备；\n同学之间无法共享菜单；\n清缓存即全部丢失", "不采用\n（不满足共享）"],
              ["静态 JSON\n随包发布", "实现最简单，\n无需任何后端",
               "菜单更新必须重新提审发版；\n无法记录用户个体数据", "不采用\n（无法演进）"],
          ],
          widths=[2.8, 4.2, 5.6, 1.8],
          caption="数据库选型方案对比", caption_no=1, size=9.5)

    para(doc, "选型的决定性理由是「客户端直连」：云数据库允许小程序直接从端上发起查询，"
              "省掉了整个业务服务器层。对本项目而言，推荐算法是端内纯函数计算，"
              "只需要读取菜品数据，因此服务端仅承担存储职责——这正是 Serverless 数据库"
              "最合适的场景。", first_line=True, space_before=6)

    # ─────────────────────────────── 5.3 概念设计
    h2(doc, "5.3　概念设计（E-R 关系）")
    para(doc, "系统识别出三个实体：菜品（Dish）、用户口味档案（TasteProfile）、"
              "吃过记录（Record）。三者关系如下：", first_line=True)
    code_block(doc, [
        "   ┌──────────────────┐                    ┌──────────────────┐",
        "   │  TasteProfile    │                    │      Dish        │",
        "   │  用户口味档案     │                    │      菜品        │",
        "   ├──────────────────┤                    ├──────────────────┤",
        "   │ openid      (PK) │                    │ id         (PK)  │",
        "   │ likeTags         │                    │ name             │",
        "   │ avoidTags        │                    │ stall            │",
        "   │ allergens        │                    │ location         │",
        "   │ avoidStaples     │                    │ price  / spicy   │",
        "   │ maxSpicy         │                    │ meal   / tags    │",
        "   │ budget           │                    │ allergens        │",
        "   │ updatedAt        │                    │ available        │",
        "   └──────────────────┘                    └──────────────────┘",
        "            │ 1                                    1 │",
        "            │                                        │",
        "            │                                        │ n",
        "            │           ┌──────────────────┐         │",
        "            └──1───────►│      Record      │◄────────┘",
        "                        │     吃过记录      │",
        "                        ├──────────────────┤",
        "                        │ openid      (FK) │",
        "                        │ dishId      (FK) │",
        "                        │ dateKey          │",
        "                        │ meal   / feedback│",
        "                        │ ts   / stall     │",
        "                        └──────────────────┘",
        "",
        "   关系：TasteProfile 1 ── n Record    （一个用户可有多条记录）",
        "         Dish         1 ── n Record    （一道菜可被吃多次）",
    ])

    para(doc, "三个实体的业务含义与关系解读：", first_line=True, space_before=6, bold=True,
         space_after=3)
    bullet(doc, "菜品与吃过记录是「1 : n」——同一道菜会被不同人、不同日期反复吃，"
                "这正是防腻算法的数据基础：按 dishId 统计近 7 天出现次数，次数越多降权越狠。")
    bullet(doc, "口味档案与吃过记录是「1 : n」——以 openid 关联，使同一用户的偏好与历史"
                "可以在不同设备间保持一致。")
    bullet(doc, "菜品与口味档案之间**不建立直接关联**：口味档案存的是「标签集合」"
                "（如 likeTags = [下饭, 家常]），与菜品的 tags 字段在查询时做集合交集判断，"
                "属于弱关联。这样新增一道菜无需维护任何关联表。")

    # ─────────────────────────────── 5.4 逻辑设计
    h2(doc, "5.4　逻辑设计（三个集合的结构）")
    para(doc, "三个集合（文档型数据库中的「表」）以扁平结构存储，不做嵌套。"
              "集合定义如下：", first_line=True)
    table(doc,
          ["集合名", "业务含义", "记录规模", "主键 / 关联键", "访问权限"],
          [
              ["dishes", "菜品库：商家、菜品、价格、\n口味标签、过敏原等", "百级",
               "id（形如 d101）", "所有用户可读\n仅管理员可写"],
              ["tastes", "口味档案：忌口、过敏原、\n预算、辣度上限、避重主食", "与用户数同级",
               "openid（隐式）", "仅创建者\n可读写"],
              ["records", "吃过记录：菜品、日期、\n餐段、满意度反馈", "与「用户×天数」\n同级",
               "openid + dishId\n+ dateKey", "仅创建者\n可读写"],
          ],
          widths=[1.8, 4.8, 2.6, 3.0, 2.4],
          caption="云数据库集合定义", caption_no=2, size=9.5)

    # 5.4.1 dishes
    h3(doc, "5.4.1　菜品实体 dishes（15 字段）")
    para(doc, "菜品是系统的主数据，字段设计围绕「推荐算法需要什么」展开。"
              "共 15 个字段，其中 13 个必填、2 个可选（weight / note）：",
         first_line=True, space_after=4)
    table(doc,
          ["序号", "字段", "类型", "取值 / 示例", "设计意图"],
          [
              ["1", "id", "string", "d101", "全局唯一主键；Upsert 去重依据，吃过记录靠它关联"],
              ["2", "name", "string", "打抛牛肉饭", "展示名，不含逗号与竖线"],
              ["3", "stall", "string", "提走 / 麦当劳", "商家名；防腻算法按它聚合降权，同商家多菜须同名"],
              ["4", "location", "string", "食堂 / 堕落街 / 校外", "距离三档枚举；支持「在哪个片区」筛选"],
              ["5", "meal", "string", "早|中|晚", "供应餐段，多值竖线分隔；勾选餐段时据此过滤"],
              ["6", "price", "number", "20", "单价（元），纯数字；预算过滤依据"],
              ["7", "spicy", "number", "0–3", "辣度「上限」语义；按上限硬过滤，超限排除"],
              ["8", "meat", "string", "荤 / 素 / 荤素", "荤素属性；荤素菜对两类需求都放行"],
              ["9", "staple", "string", "饭 / 面 / 粉 / 粥 / 无", "主食类型；支撑「不想吃面」式排除"],
              ["10", "tags", "string", "重口|下饭|热乎", "口味与体感标签；推荐打分的匹配主力"],
              ["11", "allergens", "string", "花生 / 奶 / 无", "过敏原；命中即排除，**永不放松**"],
              ["12", "calories", "number", "650", "估算热量（kcal），仅展示，不参与筛选"],
              ["13", "available", "string", "是 / 否", "停售标记；停售保留行不删除，维持历史关联"],
              ["14", "weight", "number", "1.0", "可选。基础权重偏置：1.3 加权推广，0.8 降权"],
              ["15", "note", "string", "可辣可不辣", "可选。内部备注，推荐页作副标题展示"],
          ],
          widths=[1.0, 1.8, 1.4, 3.4, 7.0],
          caption="菜品实体 dishes 数据字典", caption_no=3, size=9)

    para(doc, "字段设计中的三个关键取舍：", first_line=True, space_before=6, bold=True,
         space_after=3)
    bullet(doc, "**多值字段用单列竖线分隔**（meal / tags / allergens），而不是拆成关联表。"
                "原因是录入端是 Excel：一张表能录入完，运营成本最低；解析侧 parseMulti "
                "统一处理，同时兼容字符串与数组两种形态。")
    bullet(doc, "**spicy 存「上限」而非「实际值」**：菜品写 0 表示「这份菜吃得到不辣版本」。"
                "若把可选辣的菜写成 1，会把所有选「不辣」的用户错误排除。")
    bullet(doc, "**weight 与 note 设为可选**：绝大多数菜用默认权重 1.0，"
                "不必为每一行都填写；CSV 缺列时解析侧自动补默认值。")

    # 5.4.2 tastes
    h3(doc, "5.4.2　口味档案 tastes（7 字段）")
    table(doc,
          ["序号", "字段", "类型", "取值范围 / 示例", "设计意图"],
          [
              ["1", "likeTags", "array<string>", "[\"下饭\",\"家常\"]",
               "正向偏好，对应 dishes.tags；打分阶段做集合交集"],
              ["2", "avoidTags", "array<string>", "[\"重辣\"]",
               "反向偏好，命中即排除；用于「不想吃太辣」这类表达"],
              ["3", "allergens", "array<string>", "[\"花生\",\"奶\"]",
               "过敏忌口；8 个枚举值，命中即硬排除且永不放松"],
              ["4", "avoidStaples", "array<string>", "[\"面\"]",
               "不想吃的主食；对应 dishes.staple"],
              ["5", "maxSpicy", "number", "0 / 1 / 2 / 3", "辣度耐受上限，默认 3（多辣都行）"],
              ["6", "budget", "number", "0 / 10 / 15 / 20", "每餐预算上限（元），0 表示不限"],
              ["7", "updatedAt", "number", "时间戳（毫秒）", "是否完成冷启动的判定依据"],
          ],
          widths=[1.0, 2.4, 2.8, 3.4, 5.0],
          caption="口味档案 tastes 数据字典", caption_no=4, size=9)

    para(doc, "该集合的两个设计要点：", first_line=True, space_before=6, bold=True,
         space_after=3)
    bullet(doc, "**建档而非注册**：档案由 openid 隐式标识，用户无需注册登录。"
                "首次保存时若云端无记录则新增，有则更新，天然幂等。")
    bullet(doc, "**词表校验前置**：所有数组字段在写入前经 normalize() 按词表过滤，"
                "词表外的脏值直接被丢弃，避免非法数据污染推荐逻辑。")

    # 5.4.3 records
    h3(doc, "5.4.3　吃过记录 records（9 字段）")
    table(doc,
          ["序号", "字段", "类型", "取值 / 示例", "设计意图"],
          [
              ["1", "openid", "string", "系统自动注入", "记录归属者；云开发自动附加，端上无需手填"],
              ["2", "dishId", "string", "d110", "关联 dishes.id；防腻统计的聚合键"],
              ["3", "stall", "string", "提走", "冗余存商家名；即使菜品改名也不影响防腻判断"],
              ["4", "name", "string", "打抛牛肉饭", "冗余存菜名；用于历史展示，避免回查主表"],
              ["5", "date", "string", "ISO 8601 时刻", "精确消费时刻，含时区偏移"],
              ["6", "dateKey", "string", "2026-11-19", "本地自然日；**「近 N 天」只用它计算**"],
              ["7", "meal", "string", "早 / 中 / 晚", "消费时段；取自用户勾选，而非钟点推断"],
              ["8", "feedback", "string", "up / down / 空串", "二值满意度，喂给后续偏好调整"],
              ["9", "ts", "number", "时间戳（毫秒）", "排序与本地缓存裁剪依据"],
          ],
          widths=[1.0, 2.0, 2.2, 3.4, 6.0],
          caption="吃过记录 records 数据字典", caption_no=5, size=9)

    para(doc, "记录实体有四处值得说明的设计：", first_line=True, space_before=6, bold=True,
         space_after=3)
    bullet(doc, "**同时存 date 与 dateKey 两套时间**：前者是精确时刻，后者是本地自然日。"
                "「近 7 天」必须用 dateKey 计算——若直接用 UTC 时刻比较，"
                "晚上 8 点那顿饭后会被算成前一天，防腻窗口就错位了。")
    bullet(doc, "**stall 与 name 做冗余存储**：换菜单或菜品改名后，历史记录仍能显示"
                "当时吃的是什么，不必回查 dishes（菜品可能已停售或删除）。")
    bullet(doc, "**feedback 允许空串**：用户点「就吃这个」时通常不给评价，"
                "空串表示「未评价」，与 up / down 明确区分。")
    bullet(doc, "**本地优先写入**：每次记录先写本机 Storage 再尝试写云端，"
                "断网或云端异常时不丢数据，下次读取时合并去重。")

    # ─────────────────────────────── 5.5 物理设计
    h2(doc, "5.5　物理设计")
    para(doc, "文档型数据库没有传统意义上的建表语句，物理设计体现在"
              "查询方式、索引策略与编码规范上。", first_line=True)

    h3(doc, "5.5.1　查询与分页策略")
    para(doc, "云数据库客户端查询存在单次 20 条的上限，因此菜品库采用循环分页读取：",
         first_line=True, space_after=4)
    code_block(doc, [
        "// utils/dishes.js —— 分页取全（云端单次最多返回 20 条）",
        "const all = [];",
        "const PAGE = 20;",
        "for (let skip = 0; skip < 200; skip += PAGE) {",
        "  const res = await db.collection('dishes')",
        "    .where({ available: '是' })      // 只取在售，停售行不参与推荐",
        "    .skip(skip).limit(PAGE).get();",
        "  all.push(...(res.data || []));",
        "  if (batch.length < PAGE) break;    // 最后一页不足 20 条即结束",
        "}",
    ])
    para(doc, "同理，吃过记录按 dateKey 做范围查询并倒序取前 100 条：",
         first_line=True, space_before=4, space_after=4)
    code_block(doc, [
        "// utils/records.js —— 只取近 N 天，避免全表扫描",
        "const _ = db.command;",
        "db.collection('records')",
        "  .where({ dateKey: _.gte(sinceKey) })   // sinceKey = 今天 - (N-1) 天",
        "  .orderBy('ts', 'desc')",
        "  .limit(100)",
        "  .get();",
    ])

    h3(doc, "5.5.2　索引设计")
    table(doc,
          ["集合", "索引字段", "查询场景", "说明"],
          [
              ["dishes", "available", "推荐页只取在售菜品", "最频繁的查询条件，命中率 100%"],
              ["dishes", "id", "Upsert 导入去重", "云开发对主键自动建索引"],
              ["records", "dateKey", "近 N 天记录范围查询", "配合 orderBy(ts) 走复合查询"],
              ["records", "dishId", "按菜品统计防腻信号", "端内聚合，量级小"],
              ["tastes", "openid", "读取本人档案", "云开发按用户天然隔离"],
          ],
          widths=[2.0, 2.6, 5.4, 5.0],
          caption="索引设计", caption_no=6, size=9.5)

    h3(doc, "5.5.3　编码与存储规范")
    bullet(doc, "**字符编码**：CSV 导入必须为 UTF-8 **无 BOM**。带 BOM 会让首列名变成 "
                "\\ufeffid，Upsert 时认不出主键，表现为「导入了但菜单没变」。")
    bullet(doc, "**换行符**：统一 LF。CRLF 云端可解析，但容易在多值字段末尾带入 \\r，"
                "导致标签匹配失败。")
    bullet(doc, "**多值分隔符**：半角竖线 |，不用逗号（会被 CSV 切列）、不用顿号。")
    bullet(doc, "**数值字段**：price / spicy / calories / weight 存纯数字，"
                "不带「元」「kcal」等单位，否则字符串比较会出现 \"12元\" > \"20\" 的错误。")

    # ─────────────────────────────── 5.6 完整性设计
    h2(doc, "5.6　数据完整性设计")
    para(doc, "文档型数据库不提供外键约束与事务，完整性靠「导入前校验 + 运行时归一化」"
              "两层保障实现。", first_line=True)

    h3(doc, "5.6.1　实体完整性")
    bullet(doc, "**id 全局唯一**：导入前 check_menu.py 逐行检查 id 格式（d + 至少 3 位数字）"
                "与重复，重复直接报错并指出行号。")
    bullet(doc, "**id 一经确定不再修改**：records 通过 dishId 关联历史，改 id 会让"
                "「近 7 天吃过」指向不存在的菜，防腻机制静默失效。")

    h3(doc, "5.6.2　参照完整性")
    para(doc, "没有数据库级外键，改用以下三条规则替代：", first_line=True, space_after=4)
    table(doc,
          ["关联", "约束方式", "违反后果与防护"],
          [
              ["records.dishId → dishes.id", "导入前校验 id 存在性；菜品下架不删行",
               "菜品改为 available=否 保留行，历史记录始终可解析"],
              ["records.stall = dishes.stall", "记录时冗余写入商家名",
               "即使菜品改名，历史记录的防腻判断不受影响"],
              ["tastes / records 同属一人", "均由云开发按 openid 自动隔离",
               "无法跨用户读写，天然满足"],
          ],
          widths=[4.6, 5.0, 5.4],
          caption="参照完整性保障方式", caption_no=7, size=9.5)

    h3(doc, "5.6.3　用户定义完整性")
    table(doc,
          ["字段", "约束", "校验位置"],
          [
              ["meal", "仅 早 / 中 / 晚，可多值", "check_menu.py + normalizeNarrow()"],
              ["meat", "仅 荤 / 素 / 荤素", "check_menu.py"],
              ["staple", "仅 饭 / 面 / 粉 / 粥 / 无", "check_menu.py"],
              ["spicy", "0 ≤ 值 ≤ 3 的整数", "check_menu.py"],
              ["price", "> 0 的数值", "check_menu.py"],
              ["tags", "必须在 24 词词表内", "check_menu.py（最易出错项）"],
              ["available", "仅 是 / 否", "check_menu.py"],
              ["ENUM 类字段（tastes）", "写入前按词表过滤，脏值丢弃", "store.js normalize()"],
          ],
          widths=[4.2, 5.4, 5.4],
          caption="用户定义完整性约束", caption_no=8, size=9.5)

    # ─────────────────────────────── 5.7 安全与权限
    h2(doc, "5.7　安全与权限设计")
    para(doc, "权限完全依托云开发的集合级权限模型，按「数据敏感度」分两档设置：",
         first_line=True)
    table(doc,
          ["集合", "权限设置", "设计理由"],
          [
              ["dishes", "所有用户可读\n仅创建者可读写",
               "菜品是公共数据，所有同学都要读；写入只在控制台或云函数进行，"
               "普通用户写不进去"],
              ["tastes", "仅创建者可读写",
               "口味档案属于个人数据，云开发按 openid 自动隔离，他人不可见"],
              ["records", "仅创建者可读写",
               "吃过记录属于个人行为数据，同样按 openid 隔离"],
          ],
          widths=[2.0, 4.4, 8.2],
          caption="集合权限配置", caption_no=9, size=9.5)

    para(doc, "三个安全设计要点：", first_line=True, space_before=6, bold=True, space_after=3)
    bullet(doc, "**身份即 openid，不做账号体系**：云开发在小程序调用时自动注入 openid，"
                "端上无法伪造。省掉了注册、登录、密码存储与找回全套流程，"
                "也就没有了密码泄露的风险面。")
    bullet(doc, "**管理员操作走云函数**：批量删除、建集合等敏感动作在小程序端做不到"
                "（端上只能删自己创建的记录），必须通过 initDb / resetDishes 云函数执行，"
                "而云函数需先部署且有调用权限才能运行。")
    bullet(doc, "**删除操作双重确认**：resetDishes 清空整个集合时必须显式传入 "
                "confirm: \"DELETE-ALL\"，否则直接拒绝，防止误调用导致数据全失。")

    para(doc, "注意：删除集合会同时重置权限设置。重建同名集合后必须回"
              "「集合 → 权限设置」重新设为「所有用户可读，仅创建者可读写」，"
              "否则其他同学读不到菜单，推荐页会静默退回到本地缓存。",
         first_line=True, space_before=6, color=GREY)

    # ─────────────────────────────── 5.8 数据生命周期
    h2(doc, "5.8　数据生命周期管理")

    h3(doc, "5.8.1　菜单数据的维护流程")
    para(doc, "菜单是本系统中唯一需要周期性维护的数据，其生命周期为：", first_line=True,
         space_after=4)
    code_block(doc, [
        "  ① 编辑 CSV          data/菜单模板.csv（Excel 打开，UTF-8 保存）",
        "        │",
        "  ② 本地校验          py tools/check_menu.py  → 字段/词表/编码全过才继续",
        "        │",
        "  ③ 同步兜底数据      node tools/gen_demo_dishes.js → 生成 demo-dishes.js",
        "        │",
        "  ④ 清空旧菜单        云函数 resetDishes（scope=legacy）或删集合重建",
        "        │",
        "  ⑤ 导入新菜单        云开发控制台「导入」→ 冲突模式 Upsert",
        "        │",
        "  ⑥ 验证            管理员页「菜品 N 条」应等于 CSV 数据行数",
    ])
    para(doc, "其中第 ④ 步不可省略：控制台的导入只有 Insert 与 Upsert 两种模式，"
              "**都不会删除 CSV 里没有的行**。若只导入不清空，旧菜单会与新菜单混在一起，"
              "表现为「我明明导入了新菜单，怎么还有些旧菜」。",
         first_line=True, space_before=4)

    h3(doc, "5.8.2　缓存分层与失效策略")
    para(doc, "为了减少云端查询并保证弱网可用，菜品读取设计为三级缓存：",
         first_line=True, space_after=4)
    table(doc,
          ["层级", "存储位置", "有效期", "作用"],
          [
              ["一级", "云数据库", "实时", "数据真源"],
              ["二级", "本地 Storage", "30 分钟", "弱网或云端不可用时仍可出结果"],
              ["三级", "内置 demo-dishes.js", "随版本发布", "首次安装、尚未导入云端时的兜底"],
          ],
          widths=[1.6, 4.6, 3.2, 5.2],
          caption="菜品数据三级缓存", caption_no=10, size=9.5)
    para(doc, "缓存设计了 30 分钟的有效期而非永久有效——早期版本只看「缓存里有没有数据」"
              "不看新鲜度，导致云端一旦读取失败，这台设备就会永远显示上次那份旧菜单。"
              "现在过期缓存会被主动丢弃并回落到内置数据，推荐页底部也会明示当前数据来源。",
         first_line=True, space_before=4)

    h3(doc, "5.8.3　数据保留与清理")
    bullet(doc, "**停售菜品不删除行**，改为 available=否。删除会让 records 中的 dishId "
                "指向不存在的菜，防腻信号随之失效。")
    bullet(doc, "**合并菜品保留被合并行**（同样置 available=否），并在 note 中标注"
                "「已并入 dXXX」，保证历史记录可追溯。")
    bullet(doc, "**本地记录上限 400 条**：按时间戳倒序裁剪，防止 Storage 无限膨胀。"
                "云端记录不主动清理（量级在万级以内，远未触及容量限制）。")

    # ─────────────────────────────── 5.9 关键设计决策
    h2(doc, "5.9　关键设计决策与取舍")
    para(doc, "以下五个决策贯穿整个数据库设计，也是答辩中最可能被追问的点：",
         first_line=True)
    table(doc,
          ["决策", "选择", "放弃的方案", "理由"],
          [
              ["存储模型", "文档型（扁平集合）", "关系型（多表 JOIN）",
               "客户端直连，无 JOIN 能力；数据规模小，扁平足够"],
              ["关联方式", "id / openid 手工关联", "外键约束",
               "文档库不支持外键；用「不删行 + 冗余字段」达到同等效果"],
              ["多值字段", "单列竖线分隔", "关联子表",
               "录入端是 Excel，一表录完运营成本最低"],
              ["账号体系", "openid 隐式标识", "注册登录 + 密码",
               "无密码即无泄露风险，也省掉全套账号流程"],
              ["菜品删除", "标记停售（软删除）", "物理删除",
               "保住历史记录关联，防腻机制不失效"],
          ],
          widths=[2.4, 3.4, 3.4, 5.6],
          caption="关键设计决策对比", caption_no=11, size=9.5)

    # ─────────────────────────────── 5.10 小结
    h2(doc, "5.10　本章小结")
    para(doc, "本系统的数据库设计遵循「够用即止」原则，在 Serverless 约束下"
              "用最简单的结构满足了三类数据需求：", first_line=True)
    bullet(doc, "**三个集合、扁平结构**：无需 JOIN，客户端直连即可完成全部查询。")
    bullet(doc, "**15 字段覆盖推荐全流程**：从硬过滤所需的 price / spicy / allergens，"
                "到打分所需的 tags / weight，一道菜的完整决策信息在一个文档内即可取到。")
    bullet(doc, "**完整性靠两层保障**：导入前 check_menu.py 静态校验，"
                "运行时 normalize() 动态归一化，弥补了无外键约束的短板。")
    bullet(doc, "**权限按敏感度分档**：菜品公共可读，个人数据仅本人可读写，"
                "敏感操作收归云函数。")
    para(doc, "设计的主要局限在于：文档型数据库缺乏事务支持，"
              "跨集合的一致性（如「写入记录的同时更新档案」）只能靠应用层保证。"
              "在当前数据规模与业务复杂度下，这一取舍是可接受的；"
              "若未来扩展到多校区、多租户，则需要考虑引入事务或迁移到关系型数据库。",
         first_line=True, space_before=6)


# ═══════════════════════════════════════════════ 主入口
def main():
    doc = Document()

    sec = doc.sections[0]
    sec.page_width = Cm(21.0)
    sec.page_height = Cm(29.7)
    sec.left_margin = Cm(3.0)
    sec.right_margin = Cm(3.0)
    sec.top_margin = Cm(2.5)
    sec.bottom_margin = Cm(2.5)

    normal = doc.styles["Normal"]
    normal.font.name = BODY_FONT
    normal.font.size = Pt(12)
    normal.element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)

    add_page_number_footer(sec)

    build(doc)

    doc.save(OUT)
    print(f"[OK] {OUT}")
    print(f"     段落数 {len(doc.paragraphs)} · 表格数 {len(doc.tables)}")


if __name__ == "__main__":
    main()
