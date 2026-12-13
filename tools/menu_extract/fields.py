#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
模块 5/5 · 字段推断 + CSV 产出

**这一步是本插件最需要被理解为「草稿」的地方。**

OCR 能从录屏里拿到的只有：菜名、价格、档口/位置、简介。而 `dishes` 集合
共 16 个字段，其中 spice / meat / staple / allergens / calories 是**菜品
属性，不写在菜单上**，任何 OCR 都读不出来。所以本模块：

  - 「读到」的字段 → 直接采用，标记为 evidence（有证据）
  - 「推断」的字段 → 用菜名/简介关键词规则推断，标记为 inferred（⚠ 待确认）
  - 推断不出来的 → 给**能通过校验的保守缺省值**，同样标记 inferred

设计原则：**宁可给保守缺省值让人改，也不让 CSV 过不了 check_menu.py。**
每道菜都带 `_meta.inferred` 列表，人来复核时只看这几项即可，不用重看视频。

词表与 tools/check_menu.py 严格一致（那边是唯一真源，改动要同步）。
"""
from __future__ import annotations

import csv
import io
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from .merge import Dish

# ---- 与 check_menu.py 保持一致（唯一真源：tools/check_menu.py）----
COLS = ["id", "name", "stall", "location", "meal", "price", "spicy",
        "meat", "staple", "tags", "allergens", "calories", "available",
        "weight", "note"]

TAG_VOCAB = {
    "清淡", "重口", "重辣", "微辣", "酸甜", "家常", "下饭", "汤面", "热乎",
    "便宜", "快餐", "出餐快", "饱腹", "解馋", "聚餐",
    "低卡", "减脂", "凉菜",
    "早餐", "加餐", "小吃", "甜点", "奶茶", "烤肉",
}

# ---- 关键词规则表：菜名/简介 → 属性 ----
SPICY_RULES = [
    (3, r"重辣|特辣|爆辣|变态辣|超辣|川味|水煮|毛血旺|麻辣香锅"),
    (2, r"麻婆|麻辣|辣子|干锅|剁椒|红油|辣炒"),
    (1, r"微辣|辣|香辣|酸辣"),
]
STAPLE_RULES = [
    ("粥", r"粥|稀饭"),
    ("粉", r"粉(?!蒸)|米线|河粉|螺蛳"),
    ("面", r"面(?!食窗口)|拉面|刀削|烩面|意面|乌冬"),
    # 「下饭」是口味描述不是主食，必须排除，否则干煸豆角会被判成主食=饭
    ("饭", r"(?<!下)饭|盖浇|煲仔|炒饭|拌饭|套餐"),
]
# 荤素：先判素再判荤，两者都不中给「荤素」。
# 注意「饺子/包子/面」这类只说明主食形态，不能当荤素证据——
# 早期版本用「饺」判素，把猪肉白菜饺子误判成素菜。
MEAT_S = r"素|时蔬|青菜|豆腐|豆角|芹菜|百合|藕|笋|菌|海带|凉拌|沙拉|土豆片|西葫芦|茄子"
MEAT_M = r"肉丝|肉片|鸡丁|鸡块|鸡米|牛肉|猪肉|羊肉|排骨|里脊|鸡腿|鱼|虾|丸子|肥牛"

ALLERGEN_RULES = [
    ("花生", r"花生|宫保"),
    ("鸡蛋", r"蛋(?!白质)|蛋花|蒸蛋"),
    ("奶", r"奶(?!油果)|芝士|奶油|黄油"),
    ("麸质", r"面|饼|馒头|包子|饺|油条|饼皮"),
    ("大豆", r"豆腐|豆干|豆角|豆浆|酱油"),
    ("鱼", r"鱼(?!香)|酸菜鱼|烤鱼|鱼片"),
    ("虾", r"虾仁|河虾|基围虾"),
]

DEFAULT_LOCATION = "未标注位置"
DEFAULT_MEAL = "中"
DEFAULT_STALL = "未标注窗口"


def infer_spicy(d: Dish) -> int:
    """辣度：0 不辣 / 1 微辣 / 2 中辣 / 3 重辣。说明里出现辣字才算，不脑补。"""
    text = d.name + " " + " ".join(d.desc)
    for level, pat in SPICY_RULES:
        if re.search(pat, text):
            return level
    return 0


def infer_staple(d: Dish) -> str:
    text = d.name + " " + " ".join(d.desc)
    for staple, pat in STAPLE_RULES:
        if re.search(pat, text):
            return staple
    return "无"


def infer_meat(d: Dish) -> str:
    """荤素：先看明确的食材词，宁可给「荤素」也不指错人。"""
    text = d.name + " " + " ".join(d.desc)
    has_s = bool(re.search(MEAT_S, text))
    has_m = bool(re.search(MEAT_M, text))
    if has_m and not has_s:
        return "荤"
    if has_s and not has_m:
        return "素"
    return "荤素"


def infer_allergens(d: Dish) -> str:
    hits = []
    for allergen, pat in ALLERGEN_RULES:
        if re.search(pat, d.name + " " + " ".join(d.desc)):
            hits.append(allergen)
    return "|".join(hits) if hits else "无"


def infer_tags(d: Dish, spicy: int, meat: str, price: float | None) -> str:
    text = d.name + " " + " ".join(d.desc)
    tags: list[str] = []

    def add(t: str) -> None:
        if t in TAG_VOCAB and t not in tags:
            tags.append(t)

    if spicy >= 3:
        add("重辣"), add("重口")
    elif spicy == 2:
        add("微辣"), add("重口")
    elif spicy == 1:
        add("微辣")
    else:
        add("清淡")

    if price is not None and price <= 12:
        add("便宜")
    if re.search(r"下饭|配饭|送米饭|盖浇", text):
        add("下饭")
    if re.search(r"酸甜|糖醋|鱼香|番茄|冬阴功|酸辣", text):
        add("酸甜")
    # 汤面标签只给真正的汤面/粥类，不能因为「下饭」二字就加
    if re.search(r"汤面|汤粉|牛肉面|拉面|粥|砂锅", text):
        add("汤面")
        add("热乎")
    if re.search(r"家常|妈妈|窗口", text):
        add("家常")
    if re.search(r"养生|低油|清淡|爽口|时蔬", text):
        add("低卡")
    if re.search(r"沙拉|凉拌|凉菜|盘中", text):
        add("凉菜")
    if re.search(r"现炒|现做|出餐|快餐", text):
        add("出餐快")
    if re.search(r"大份|管饱|饱腹|加量", text):
        add("饱腹")
    if re.search(r"解馋|馋|过瘾", text):
        add("解馋")
    if re.search(r"聚餐|合吃|家常菜", text):
        add("聚餐")

    if not tags:                    # 校验要求 tags 非空
        add("家常")
    return "|".join(tags)


def infer_calories(d: Dish, meat: str, staple: str, price: float | None) -> int:
    """
    热量估算：菜单上从不标注，只能按品类给区间中值。
    宁可粗，也不要给一个看起来精确的假数字——docs/02 写明了允许 ±20%。
    """
    base = 420
    if staple == "饭":
        base = 560
    elif staple == "面":
        base = 520
    elif staple == "粉":
        base = 500
    elif staple == "粥":
        base = 240
    if meat == "素":
        base = int(base * 0.72)
    if re.search(r"红烧|炸|酥|糖醋|干锅|水煮", d.name):
        base = int(base * 1.15)
    if re.search(r"汤|清炒|蒸|粥", d.name):
        base = int(base * 0.85)
    return max(60, base)


@dataclass
class DraftRow:
    dish: Dish
    fields: dict[str, str] = field(default_factory=dict)
    inferred: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "id": self.fields.get("id"), "name": self.fields.get("name"),
            "price": self.fields.get("price"),
            # 档口/在册字段直接给字段值，面板要显示的是「已推断后的行」，
            # 不是原始观测 —— 早期版本只给 inferred 列表，面板只能显示占位符。
            "stall": self.fields.get("stall"),
            "meal": self.fields.get("meal"),
            "spicy": self.fields.get("spicy"),
            "meat": self.fields.get("meat"),
            "staple": self.fields.get("staple"),
            "tags": self.fields.get("tags"),
            "inferred": self.inferred,
            "evidence": {
                "best_frame": self.dish.best.frame_index,
                "frame_path": self.dish.best.frame_path,
                "name_box": self.dish.best.name_box,
                "price_box": self.dish.best.price_box,
                "seen_in_frames": self.dish.seen,
                "ocr_score": round(self.dish.best.score, 4),
                "variants": self.dish.variants,
                "page": self.dish.best.page,
            },
        }


def build_rows(dishes: list[Dish], start_id: int = 1,
               default_meal: str = DEFAULT_MEAL) -> list[DraftRow]:
    rows: list[DraftRow] = []
    n = start_id
    for d in dishes:
        spicy = infer_spicy(d)
        meat = infer_meat(d)
        staple = infer_staple(d)
        allergens = infer_allergens(d)
        tags = infer_tags(d, spicy, meat, d.price)
        calories = infer_calories(d, meat, staple, d.price)

        inferred = []
        if d.price is None:
            inferred.extend(["price", "calories"])
        inferred.extend(["spicy", "meat", "staple", "allergens", "calories", "meal", "location", "tags"])
        if d.stall is None:
            inferred.append("stall")

        row = DraftRow(dish=d)
        row.inferred = sorted(set(inferred), key=inferred.index)
        row.fields = {
            "id": f"d{n:03d}",
            "name": d.name,
            "stall": d.stall or DEFAULT_STALL,
            "location": DEFAULT_LOCATION,
            "meal": default_meal,
            "price": f"{d.price:g}" if d.price is not None else "",
            "spicy": str(spicy),
            "meat": meat,
            "staple": staple,
            "tags": tags,
            "allergens": allergens,
            "calories": str(calories),
            "available": "是",
            "weight": "1.0",
            "note": (" ".join(d.desc)[:60] if d.desc else ""),
        }
        rows.append(row)
        n += 1
    return rows


def write_csv(rows: list[DraftRow], path: Path) -> None:
    """
    写出 UTF-8 / LF 的 CSV。
    注意：csv 模块在 Windows 上默认 CRLF，check_menu.py 会警告，
    所以显式指定 lineterminator="\\n" 并直接写字节，避免平台换行转换。
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=COLS, lineterminator="\n")
    w.writeheader()
    for r in rows:
        w.writerow({c: r.fields.get(c, "") for c in COLS})
    path.write_bytes(buf.getvalue().encode("utf-8"))


def write_review(rows: list[DraftRow], path: Path, extra: dict | None = None) -> None:
    """复核清单：只列需要人确认的字段 + 证据帧，复核时不必重看视频。"""
    payload = {
        "generated_at": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
        "rows": [r.to_dict() for r in rows],
        "field_coverage": _coverage(rows),
    }
    if extra:
        payload.update(extra)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _coverage(rows: list[DraftRow]) -> dict:
    total = len(rows) or 1
    ev = {"name": total, "price": sum(1 for r in rows if r.dish.price is not None),
          "stall": sum(1 for r in rows if r.dish.stall)}
    return {
        "rows": len(rows),
        "evidence_name": "100%",
        "evidence_price": f"{ev['price'] / total:.0%}",
        "evidence_stall": f"{ev['stall'] / total:.0%}",
        "inferred_fields": ["spicy", "meat", "staple", "allergens", "calories", "meal", "location"],
        "note": "inferred 字段为规则推断，导入云端前请人工确认",
    }
