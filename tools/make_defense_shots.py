# -*- coding: utf-8 -*-
"""
课程设计答辩截图生成器 —— 纯 PIL 绘制 6 张界面图（不依赖浏览器/微信开发者工具）

为什么不用 headless Edge 截图：本机沙箱禁止 Chromium 的 mojo 命名管道
（platform_channel.cc:187 拒绝访问），headless 起不来。PIL 绘制完全在进程内，
结果确定、可复现，适合交付用。

输出：build/defense/01-首页.png ... 06-管理员.png（每张 750x1400，2x 逻辑分辨率）
"""
from __future__ import annotations

import os
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(__file__), "defense")
os.makedirs(OUT, exist_ok=True)

# ── 408 主题色（与 app.wxss 完全一致）──
BG = (20, 22, 25)
CARD = (34, 37, 41)
CARD2 = (30, 33, 38)
CHIP = (38, 42, 48)
INK = (227, 229, 230)
INK2 = (198, 204, 210)
INK3 = (146, 155, 163)
INK4 = (114, 123, 132)
ACCENT = (162, 211, 50)
ACCENT_SOFT = (198, 229, 126)
ACCENT_BG = (38, 49, 15)
MOSS = (75, 107, 63)
LINE = (58, 65, 73)
ON_ACCENT = (20, 22, 25)
NAVBAR = (28, 30, 33)

S = 2                      # 2x 缩放
W, H = 375 * S, 700 * S    # 单屏画布

FONT_DIR = r"C:\Windows\Fonts"
def font(size, bold=False):
    name = "msyhbd.ttc" if bold else "msyh.ttc"
    try:
        return ImageFont.truetype(os.path.join(FONT_DIR, name), size * S)
    except Exception:
        return ImageFont.load_default()

# 字号表（逻辑 px → 实绘 px）
F = {
    "h1": font(26, True), "h2": font(16, True), "h3": font(14, True),
    "body": font(13), "body_b": font(13, True), "small": font(11.5),
    "tiny": font(10), "tiny_b": font(10, True),
    "num_xl": font(28, True), "num_l": font(22, True), "num_m": font(16, True),
}

def px(v):
    return int(round(v * S))


def new_phone(title):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    # 状态栏 + 导航栏
    d.rectangle([0, 0, W, px(44)], fill=NAVBAR)
    tw = d.textlength(title, font=F["small"])
    d.text(((W - tw) / 2, px(14)), title, font=F["small"], fill=(255, 255, 255))
    d.line([0, px(44), W, px(44)], fill=(0, 0, 0), width=1)
    return img, d


def card(d, box, radius=10, fill=CARD, outline=LINE, top=None):
    x0, y0, x1, y1 = [px(v) for v in box]
    d.rounded_rectangle([x0, y0, x1, y1], radius=px(radius), fill=fill, outline=outline, width=1)
    if top:
        d.rounded_rectangle([x0, y0, x1, y0 + px(2)], radius=0, fill=top)


def text(d, xy, s, f, fill):
    # 注意：PIL 的签名是 text(xy, text, fill=None, font=None) —— fill 在第 3 位，
    # 千万不要按 (xy, text, font, fill) 的位置传，否则字体对象会被当成颜色。
    d.text((px(xy[0]), px(xy[1])), s, fill=fill, font=f)


def pill(d, x, y, label, on=False, h=34, padx=15, f=None):
    """标签胶囊；返回宽度。勾选标记用线条绘制（字体里的 ✓ 在部分字体会变豆腐块）"""
    f = f or F["body"]
    tw = d.textlength(label, font=f)
    tick_w = px(14) if on else 0
    w = tw + px(padx) * 2 + tick_w
    x0, y0, x1, y1 = px(x), px(y), px(x) + int(w), px(y) + px(h)
    d.rounded_rectangle([x0, y0, x1, y1], radius=px(9),
                        fill=ACCENT_BG if on else CARD2,
                        outline=ACCENT if on else LINE, width=px(1.5) if on else 1)
    tx = x0 + px(padx)
    d.text((tx, y0 + px(h / 2 - 8)), label, font=f,
           fill=ACCENT_SOFT if on else INK2)
    if on:
        # 手绘对勾：两段折线，不依赖字形
        cx = tx + tw + px(5)
        cy = y0 + px(h / 2)
        d.line([cx, cy + px(1), cx + px(3.5), cy + px(4.5)], fill=ACCENT, width=px(1.6))
        d.line([cx + px(3.5), cy + px(4.5), cx + px(9), cy - px(3.5)], fill=ACCENT, width=px(1.6))
    return w / S


# ═════════════════════════════════ ① 首页
def shot_home():
    img, d = new_phone("今天吃森么")
    # 头版
    card(d, (12, 58, 363, 232), radius=14, fill=(28, 30, 33), top=ACCENT)
    # logo 方块
    d.rounded_rectangle([px(160), px(88), px(216), px(144)], radius=px(14), fill=(38, 42, 48))
    tw = d.textlength("吃", font=F["h1"])
    d.text((px(188) - tw / 2, px(106)), "吃", font=F["h1"], fill=ACCENT)
    tw = d.textlength("今天吃森么", font=F["tiny"])
    d.text((px(187.5) - tw / 2, px(156)), "今天吃森么", font=F["tiny"], fill=INK4)
    tw = d.textlength("中午好呀", font=F["h1"])
    d.text((px(187.5) - tw / 2, px(180)), "中午好呀", font=F["h1"], fill=INK)
    tw = d.textlength("纠结的时间，够你多吃两口了", font=F["small"])
    d.text((px(187.5) - tw / 2, px(212)), "纠结的时间，够你多吃两口了", font=F["small"], fill=(168, 180, 176))

    # 主 CTA
    d.rounded_rectangle([px(12), px(252), px(363), px(304)], radius=px(999), fill=ACCENT)
    label = "今天吃森么  →"
    tw = d.textlength(label, font=F["h2"])
    d.text((px(187.5) - tw / 2, px(268)), label, font=F["h2"], fill=ON_ACCENT)
    tw = d.textlength("选几个标签，帮你从真实菜单里挑一道", font=F["tiny"])
    d.text((px(187.5) - tw / 2, px(316)), "选几个标签，帮你从真实菜单里挑一道", font=F["tiny"], fill=INK4)

    # 管理员入口 + 页脚
    label = "管理员 · 环境与自检"
    tw = d.textlength(label, font=F["tiny"])
    cy = px(600)
    d.text((px(187.5) - tw / 2, cy), label, font=F["tiny"], fill=INK4)
    d.line([px(187.5) - tw / 2, cy + px(18), px(187.5) + tw / 2, cy + px(18)], fill=LINE, width=1)
    tw = d.textlength("今天吃森么 · 校园选餐决策工具", font=F["tiny"])
    d.text((px(187.5) - tw / 2, px(648)), "今天吃森么 · 校园选餐决策工具", font=F["tiny"], fill=INK4)
    return img


# ═════════════════════════════════ pick 页公共头版
def pick_hero(d, step, cnt, pct, summary, none=False):
    card(d, (12, 58, 363, 300), radius=16, fill=(28, 30, 33), top=ACCENT)
    # STEP 徽章
    lab = "STEP 1 / 2"
    tw = d.textlength(lab, font=F["tiny"])
    d.rounded_rectangle([px(26), px(72), px(26) + int(tw) + px(18), px(94)],
                        radius=px(999), outline=MOSS, width=1)
    d.text((px(35), px(77)), lab, font=F["tiny"], fill=ACCENT)
    # 标题
    d.rectangle([px(27), px(104), px(30), px(140)], fill=ACCENT)
    text(d, (36, 106), "这顿想吃啥？", F["h1"], INK)
    text(d, (48, 144), "一步一个问题，不想选就跳过", F["small"], (168, 180, 176))

    # 进度点
    for i in range(7):
        x = 48 + i * 32
        on = (i == step)
        past = (i < step)
        fill = ACCENT if on else (ACCENT_BG if past else CARD2)
        outline = ACCENT if on else (MOSS if past else LINE)
        d.rounded_rectangle([px(x), px(172), px(x + 26), px(198)], radius=px(7),
                            fill=fill, outline=outline, width=1)
        c = ON_ACCENT if on else (ACCENT_SOFT if past else INK4)
        n = str(i + 1)
        tw = d.textlength(n, font=F["tiny"])
        d.text((px(x + 13) - tw / 2, px(178)), n, font=F["tiny"], fill=c)

    # 进度条 + 计数
    d.rounded_rectangle([px(48), px(212), px(280), px(219)], radius=px(999), fill=CARD2, outline=LINE, width=1)
    fillw = int(px(232) * pct / 100)
    if fillw > 0:
        d.rounded_rectangle([px(48), px(212), px(48) + fillw, px(219)], radius=px(999), fill=ACCENT)
    text(d, (290, 205), str(cnt), F["num_l"], ACCENT)
    text(d, (311, 214), "项已选", F["tiny"], INK4)

    # 摘要
    d.line([px(48), px(240), px(344), px(240)], fill=LINE, width=1)
    text(d, (48, 250), summary, F["small"], INK4 if none else ACCENT_SOFT)


def pick_group(d, idx, title, gtype, tags, y=316):
    """标签组卡片：tags = [(label, on), ...] 自动换行"""
    # 先算高度
    rows, cur, curw, maxw = 0, [], 0, 300
    for t in tags:
        w = (len(t[0]) * 13.5 + (18 if t[1] else 0)) + 34
        if curw + w > maxw and cur:
            rows += 1
            cur, curw = [t], w
        else:
            cur.append(t)
            curw += w + 9
    rows += 1
    h = 52 + rows * 43 + 12
    card(d, (12, y, 363, y + h), radius=12, top=MOSS)
    # 序号徽章
    lab = idx
    tw = d.textlength(lab, font=F["tiny_b"])
    d.rounded_rectangle([px(25), px(y + 15), px(25) + int(tw) + px(16), px(y + 33)],
                        radius=px(5), fill=ACCENT)
    d.text((px(33), px(y + 18)), lab, font=F["tiny_b"], fill=ON_ACCENT)
    # 标题（左霓虹竖条）
    d.rectangle([px(25 + (tw + 32) / S + 1), px(y + 13), px(25 + (tw + 32) / S + 3), px(y + 35)], fill=ACCENT)
    text(d, (25 + (tw + 32) / S + 8, y + 15), title, F["h2"], INK)
    tw2 = d.textlength(gtype, font=F["tiny"])
    text(d, (348 - tw2 / S, y + 18), gtype, F["tiny"], INK4)

    # 标签换行绘制
    cx, cy = 25, y + 52
    for label, on in tags:
        w = pill(d, cx, cy, label, on=on)
        if cx + w + 40 > 348:
            cx, cy = 25, cy + 43
            pill(d, cx, cy, label, on=on)
        cx += w + 9
    return y + h + 12


def pick_nav(d, y, prev_off=False):
    d.rounded_rectangle([px(12), px(y), px(185), px(y + 42)], radius=px(999), fill=CARD, outline=LINE, width=1)
    lab = "← 上一题"
    tw = d.textlength(lab, font=F["body"])
    d.text((px(98.5) - tw / 2, px(y + 11)), lab, font=F["body"],
           fill=INK4 if prev_off else INK2)
    d.rounded_rectangle([px(190), px(y), px(363), px(y + 42)], radius=px(999), fill=ACCENT)
    lab = "下一题 →"
    tw = d.textlength(lab, font=F["body_b"])
    d.text((px(276.5) - tw / 2, px(y + 10)), lab, font=F["body_b"], fill=ON_ACCENT)


def pick_cta(d, y):
    d.rounded_rectangle([px(12), px(y), px(363), px(y + 52)], radius=px(999), fill=ACCENT)
    lab = "今天吃森么  →"
    tw = d.textlength(lab, font=F["h2"])
    d.text((px(187.5) - tw / 2, px(y + 15)), lab, font=F["h2"], fill=ON_ACCENT)
    tw = d.textlength("选的只影响这一次，不会存成固定口味", font=F["tiny"])
    d.text((px(187.5) - tw / 2, px(y + 64)), "选的只影响这一次，不会存成固定口味", font=F["tiny"], fill=INK4)


def shot_pick1():
    img, d = new_phone("这顿想吃啥")
    pick_hero(d, 0, 2, 14, "没选也没关系，可以直接看结果", none=True)
    y = pick_group(d, "1 / 7", "哪一餐", "可多选",
                   [("早餐", False), ("午餐", True), ("晚餐", True)])
    pick_nav(d, y + 2, prev_off=True)
    pick_cta(d, y + 58)
    return img


def shot_pick5():
    img, d = new_phone("这顿想吃啥")
    pick_hero(d, 4, 5, 71, "¥40以内 · 荤 · 午餐/晚餐")
    y = pick_group(d, "5 / 7", "不想吃的主食", "可多选",
                   [("都可以吃", True), ("不吃米饭", False), ("不吃面", False),
                    ("不吃粉", False), ("不喝粥", False)])
    pick_nav(d, y + 2)
    pick_cta(d, y + 58)
    return img


def shot_pick_done():
    img, d = new_phone("这顿想吃啥")
    pick_hero(d, 7, 5, 100, "¥40以内 · 荤 · 午餐/晚餐 · 主食都可以吃")
    # 完成卡
    card(d, (12, 316, 363, 470), radius=12, top=MOSS)
    tw = d.textlength("选好了 ✓", font=F["num_l"])
    d.text((px(187.5) - tw / 2, px(350)), "选好了 ✓", font=F["num_l"], fill=ACCENT)
    tw = d.textlength("已按你选的条件去挑", font=F["small"])
    d.text((px(187.5) - tw / 2, px(390)), "已按你选的条件去挑", font=F["small"], fill=INK2)
    tw = d.textlength("← 回第 1 题改一改", font=F["tiny"])
    d.text((px(187.5) - tw / 2, px(428)), "← 回第 1 题改一改", font=F["tiny"], fill=INK4)
    pick_nav(d, 486)
    pick_cta(d, 544)
    return img


# ═════════════════════════════════ ⑤ 推荐页
def shot_recommend():
    img, d = new_phone("今天吃森么")
    # 顶栏
    text(d, (16, 58), "午餐、晚餐", F["h2"], INK)
    tw = d.textlength("午餐、晚餐", font=F["h2"])
    x = 16 + tw / S + 8
    text(d, (x, 61), "·", F["small"], INK4)
    text(d, (x + 10, 61), "18 道候选", F["small"], INK3)

    # 筛选条
    card(d, (12, 88, 363, 136), radius=8, fill=CARD2)
    text(d, (24, 96), "本次筛选", F["small"], INK2)
    text(d, (24, 114), "¥40以内 · 荤 · 主食都可以吃", F["tiny"], ACCENT)

    # 主推卡
    card(d, (12, 146, 363, 470), radius=14)
    lab = "今天就吃这个"
    tw = d.textlength(lab, font=F["tiny"])
    d.rounded_rectangle([px(28), px(164), px(28) + int(tw) + px(18), px(184)], radius=px(5), fill=ACCENT)
    d.text((px(37), px(168)), lab, font=F["tiny"], fill=ON_ACCENT)
    text(d, (28, 194), "打抛牛肉饭", F["h1"], INK)
    text(d, (28, 232), "提走 · 堕落街", F["small"], INK3)

    # 四事实
    d.rounded_rectangle([px(28), px(258), px(347), px(310)], radius=px(8), fill=CARD2)
    facts = [("¥20", "价格"), ("微辣", "辣度"), ("荤", "荤素"), ("650", "千卡")]
    for i, (v, l) in enumerate(facts):
        cx = 28 + 319 / 4 * (i + 0.5)
        tw = d.textlength(v, font=F["num_m"])
        d.text((px(cx) - tw / 2, px(266)), v, font=F["num_m"], fill=ACCENT)
        tw = d.textlength(l, font=F["tiny"])
        d.text((px(cx) - tw / 2, px(290)), l, font=F["tiny"], fill=INK4)

    # 推荐理由
    text(d, (28, 320), "· 对口：重口·下饭", F["small"], INK2)
    text(d, (28, 342), "· ¥20，在预算内 · 提走", F["small"], INK2)

    # 标签
    cx = 28
    for t in ["重口", "下饭", "热乎"]:
        w = pill(d, cx, 368, t, on=True, h=24, padx=10, f=F["tiny"])
        cx += w + 7

    # 双按钮
    d.rounded_rectangle([px(28), px(404), px(183), px(434)], radius=px(8), fill=ACCENT)
    tw = d.textlength("就吃这个", font=F["body_b"])
    d.text((px(105.5) - tw / 2, px(410)), "就吃这个", font=F["body_b"], fill=ON_ACCENT)
    d.rounded_rectangle([px(191), px(404), px(347), px(434)], radius=px(8), fill=CHIP, outline=LINE, width=1)
    tw = d.textlength("换一个", font=F["body_b"])
    d.text((px(269) - tw / 2, px(410)), "换一个", font=F["body_b"], fill=INK)

    # 备选
    text(d, (16, 484), "也可以考虑", F["small"], INK3)
    for i, (name, meta, why, score) in enumerate([
        ("黑金卤肉饭", "食餐饱 · ¥20 · 不辣", "对口：下饭·家常", "2.9"),
        ("香菜牛肉饭", "湘粤味 · ¥20 · 微辣", "对口：下饭·重口", "2.7"),
    ]):
        y = 506 + i * 60
        card(d, (12, y, 363, y + 52), radius=10)
        text(d, (26, y + 7), name, F["body_b"], INK)
        text(d, (26, y + 26), meta, F["tiny"], INK4)
        tw = d.textlength(score, font=F["small"])
        text(d, (348 - tw / S, y + 16), score, F["small"], ACCENT)

    tw = d.textlength("还有 15 道 ▼", font=F["small"])
    d.text((px(187.5) - tw / 2, px(634)), "还有 15 道 ▼", font=F["small"], fill=INK3)
    text(d, (16, 664), "数据来源：云数据库", F["tiny"], INK4)
    tw = d.textlength("重选条件 →", font=F["tiny"])
    text(d, (348 - tw / S, 664), "重选条件 →", F["tiny"], ACCENT_SOFT)
    return img


# ═════════════════════════════════ ⑥ 管理员页
def shot_admin():
    img, d = new_phone("环境与自检")
    # 头版
    card(d, (12, 58, 363, 150), radius=12, fill=(28, 30, 33), top=ACCENT)
    lab = "ADMIN"
    tw = d.textlength(lab, font=F["tiny"])
    d.rounded_rectangle([px(187.5 - tw / S / 2 - 9), px(72), px(187.5 + tw / S / 2 + 9), px(92)],
                        radius=px(999), outline=MOSS, width=1)
    d.text((px(187.5) - tw / 2, px(76)), lab, font=F["tiny"], fill=ACCENT)
    tw = d.textlength("环境与自检", font=F["h1"])
    d.text((px(187.5) - tw / 2, px(100)), "环境与自检", font=F["h1"], fill=INK)
    tw = d.textlength("前后端地基信息 · 仅管理员使用", font=F["tiny"])
    d.text((px(187.5) - tw / 2, px(130)), "前后端地基信息 · 仅管理员使用", font=F["tiny"], fill=(168, 180, 176))

    # 环境卡
    card(d, (12, 162, 363, 246), radius=12)
    text(d, (26, 172), "环境", F["body_b"], INK)
    tw = d.textlength("基础库 3.0.0 · devtools", font=F["tiny"])
    text(d, (348 - tw / S, 174), "基础库 3.0.0 · devtools", F["tiny"], INK4)
    text(d, (26, 198), "云开发环境", F["small"], INK3)
    tw = d.textlength("PUT_YOUR_ENV_ID_HERE", font=F["small"])
    text(d, (348 - tw / S, 198), "PUT_YOUR_ENV_ID_HERE", F["small"], ACCENT)
    text(d, (26, 220), "环境已连接。核对 ID 请在开发者工具里看。", F["tiny"], INK4)

    # 自检卡
    card(d, (12, 258, 363, 406), radius=12)
    text(d, (26, 268), "自检项", F["body_b"], INK)
    tw = d.textlength("已完成", font=F["tiny"])
    text(d, (348 - tw / S, 270), "已完成", F["tiny"], INK4)
    checks = [("云开发初始化", "环境已连接"), ("数据库连接", "db 实例可用"),
              ("三个集合", "dishes / tastes / records"), ("菜品数据", "21 条，够跑了")]
    for i, (l, det) in enumerate(checks):
        y = 296 + i * 27
        d.ellipse([px(26), px(y + 6), px(33), px(y + 13)], fill=ACCENT)
        text(d, (40, y), l, F["small"], INK)
        tw = d.textlength(det, font=F["tiny"])
        text(d, (348 - tw / S, y + 1), det, F["tiny"], INK4)

    # 数据量卡
    card(d, (12, 418, 363, 596), radius=12)
    text(d, (26, 428), "数据量", F["body_b"], INK)
    stats = [("21", "菜品"), ("1", "口味档案"), ("37", "吃过记录")]
    for i, (n, l) in enumerate(stats):
        cx = 12 + 351 / 3 * (i + 0.5)
        tw = d.textlength(n, font=F["num_l"])
        d.text((px(cx) - tw / 2, px(452)), n, font=F["num_l"], fill=ACCENT)
        tw = d.textlength(l, font=F["tiny"])
        d.text((px(cx) - tw / 2, px(478)), l, font=F["tiny"], fill=INK4)
    text(d, (26, 502), "推荐页读到的菜品", F["small"], INK3)
    tw = d.textlength("18 条 · 云数据库", font=F["small"])
    text(d, (348 - tw / S, 502), "18 条 · 云数据库", F["small"], INK)
    text(d, (26, 524), "这一行是推荐页真正在用的（只含在售）；", F["tiny"], INK4)
    text(d, (26, 540), "上面「菜品」是云端集合原始行数。", F["tiny"], INK4)
    d.rounded_rectangle([px(26), px(560), px(349), px(588)], radius=px(999), fill=CHIP, outline=LINE, width=1)
    tw = d.textlength("清空本地菜单缓存", font=F["small"])
    d.text((px(187.5) - tw / 2, px(568)), "清空本地菜单缓存", font=F["small"], fill=INK)
    return img


if __name__ == "__main__":
    shots = [
        ("01-首页.png", shot_home),
        ("02-筛选第1题.png", shot_pick1),
        ("03-筛选第5题.png", shot_pick5),
        ("04-筛选完成页.png", shot_pick_done),
        ("05-推荐结果页.png", shot_recommend),
        ("06-管理员自检.png", shot_admin),
    ]
    for name, fn in shots:
        img = fn()
        p = os.path.join(OUT, name)
        img.save(p)
        print(f"[OK] {p}  {img.size}")
