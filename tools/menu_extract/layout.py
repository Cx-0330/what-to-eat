#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
模块 3/5 · 版面重组（单屏 → 菜品观测）

这一步是**本项目特有业务逻辑**，生态里没有通用库可复用：
电子菜单的排版千变万化，但有一条几乎所有菜单都成立的锚点——**标价**。
所以本模块以价格框为锚，向左找菜名、向下收简介与档口，把一屏散落的
文本框重组成「一道菜」。

没有价格锚的屏（纯图片菜单、价格在图上）走降级路径：按字号分簇。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from .ocr import Box

# 价格：¥16 / 16元 / ￥15.5 / 16 / 16.00元
PRICE_RE = re.compile(r"^[¥￥$]?\s*\d{1,4}(\.\d{1,2})?\s*(元|块)?$")
PAGE_RE = re.compile(r"第\s*\d+\s*[\/／]\s*\d+\s*页|第\s*\d+\s*页|共\s*\d+\s*页")
STALL_HINT = re.compile(r"窗口|档口|食堂|楼|层|号|摊位|餐厅|Canteen|Stall", re.I)
SKIP_HINT = re.compile(r"菜单|今日|价格|以现场为准|营业|扫码|小程序|首页|客服|配送|¥|元起")


@dataclass
class DishObservation:
    """一屏里识别到的一道菜。多屏之间后续按菜名归并。"""
    name: str
    price: float | None
    stall: str | None
    desc: list[str]
    frame_index: int
    frame_path: str
    name_box: dict
    price_box: dict | None
    score: float
    page: str | None = None

    def to_dict(self) -> dict:
        return {
            "name": self.name, "price": self.price, "stall": self.stall,
            "desc": self.desc, "frame": self.frame_index,
            "frame_path": self.frame_path,
            "name_box": self.name_box,
            "price_box": self.price_box,
            "score": round(self.score, 4), "page": self.page,
        }


def _box_dict(b: Box) -> dict:
    return {"x0": round(b.x0, 1), "y0": round(b.y0, 1),
            "x1": round(b.x1, 1), "y1": round(b.y1, 1)}


def _clean(text: str) -> str:
    """去掉 OCR 常见噪声：全角空格、连续空白、误识别的装饰符。"""
    t = text.replace("\u3000", " ").replace("\xa0", " ")
    t = re.sub(r"[|｜]{2,}", " ", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t.strip("·•-—")


def _is_price(b: Box, img_w: int) -> bool:
    t = b.text.replace(" ", "")
    if not PRICE_RE.match(t):
        return False
    # 价格框通常在右侧；左侧「16」可能是菜名里的编号，误判会吃掉菜名
    return b.cx >= img_w * 0.45


def _row_text(obs_boxes: list[Box]) -> str | None:
    return None


def _plausible_name(text: str) -> bool:
    """
    菜名合理性闸门（业务规则）：
    电子菜单的菜名几乎不带空格、不超长、不以标点开头，也**不会是档口名**
    ——若被裁掉的菜名位置只剩档口行，它会被当成一道新菜（实测「川湘窗口」
    混进了菜品列表）。
    """
    t = _clean(text)
    if not t or len(t) > 18:
        return False
    if " " in t:                       # 简介通常是「空格分隔的多短语」
        return False
    if t[0] in "，。、·-—|｜":
        return False
    if STALL_HINT.search(t):           # 档口/楼层/窗口名不是菜名
        return False
    return True


def parse_frame(boxes: list[Box], img_w: int, img_h: int,
                frame_index: int, frame_path: str,
                edge_margin: float = 0.02) -> list[DishObservation]:
    """
    把一屏的文本框重组成菜品列表。

    edge_margin：距画面上下边缘 2% 以内的文本框一律丢弃。录屏滚动时被
    裁掉一半的字，OCR 出来是「西芦百合」「工炉豆免」这类废字——它们在本帧
    不可信，但同一行文字在相邻帧里是完整的，丢掉不会损失信息。
    """
    if not boxes:
        return []

    top_cut = img_h * edge_margin
    bottom_cut = img_h * (1 - edge_margin)

    prices = [b for b in boxes if _is_price(b, img_w)]
    pages = [b for b in boxes if PAGE_RE.search(b.text)]
    page = _clean(pages[0].text) if pages else None
    page_ids = {id(b) for b in pages}
    price_ids = {id(b) for b in prices}

    # 页眉/页脚/说明文字：既不是价格，也不该被当菜名
    leftovers = [b for b in boxes
                 if id(b) not in price_ids and id(b) not in page_ids
                 and not SKIP_HINT.search(b.text)]

    if prices:
        # 价格锚本身也要过滤边缘裁切的（半个价签 OCR 出来是「10二」这种）
        prices = [p for p in prices if p.y0 >= top_cut and p.y1 <= bottom_cut]
    leftovers = [b for b in leftovers
                 if b.y0 >= top_cut and b.y1 <= bottom_cut]
    if not leftovers:
        return []

    price_ids = {id(b) for b in prices}
    if prices:
        return _parse_with_price_anchor(leftovers, prices, img_w, img_h,
                                        frame_index, frame_path, page, price_ids)
    return _parse_without_price_anchor(leftovers, img_w, img_h,
                                       frame_index, frame_path, page)


def _parse_with_price_anchor(leftovers: list[Box], prices: list[Box],
                             img_w: int, img_h: int, frame_index: int,
                             frame_path: str, page: str | None,
                             price_ids: set[int]) -> list[DishObservation]:
    prices.sort(key=lambda b: b.cy)
    out: list[DishObservation] = []
    used: set[int] = set()          # Box 是可变 dataclass，不可哈希，用 id() 标识

    # 每道菜的纵向区间上界：前一个价格锚的下沿
    tops = [0.0] + [p.y1 for p in prices[:-1]]
    for i, p in enumerate(prices):
        region_top = tops[i]
        # 下一个价格锚出现的位置就是本菜的下界
        region_bottom = prices[i + 1].y0 if i + 1 < len(prices) else img_h

        # 菜名 = 价格左侧、垂直方向对齐、字号最大的那个框
        cands = [b for b in leftovers
                 if id(b) not in used
                 and b.x1 <= p.x0 + 4
                 and abs(b.cy - p.cy) <= max(p.h, b.h) * 1.6
                 and b.y0 >= region_top - 1
                 and _plausible_name(b.text)]
        if not cands:
            continue
        name_box = max(cands, key=lambda b: (b.h, -abs(b.cy - p.cy)))
        used.add(id(name_box))

        # 本菜描述行：菜名下方，且**不能越过下一道菜的名称框**。
        # 这是最容易出错的地方——滚动时下一道菜的菜名已经在画面里，
        # 若不设下界，它会被当成上一道菜的简介吞进去（d008 混入「糖醋里脊」）。
        name_height = max(name_box.h, 1.0)
        desc_limit = min(
            region_bottom + 2,
            name_box.y1 + name_height * 2.6,     # 描述区最多占 2.6 个菜名高
        )
        desc_boxes = [b for b in leftovers
                      if id(b) not in used and id(b) not in price_ids
                      and b.y0 > name_box.y1 - 2
                      and b.y1 <= desc_limit
                      and b.x0 <= name_box.x0 + name_height * 3]
        for b in desc_boxes:
            used.add(id(b))

        stall = None
        desc: list[str] = []
        for b in sorted(desc_boxes, key=lambda b: b.cy):
            t = _clean(b.text)
            if not t:
                continue
            if stall is None and STALL_HINT.search(t) and len(t) <= 16:
                stall = t
            else:
                desc.append(t)

        price_val = _price_value(p.text)
        out.append(DishObservation(
            name=_clean(name_box.text), price=price_val, stall=stall, desc=desc,
            frame_index=frame_index, frame_path=frame_path,
            name_box=_box_dict(name_box), price_box=_box_dict(p),
            score=min(name_box.score, p.score), page=page,
        ))
    return [o for o in out if o.name]


def _parse_without_price_anchor(leftovers: list[Box], img_w: int, img_h: int,
                                frame_index: int, frame_path: str,
                                page: str | None) -> list[DishObservation]:
    """
    降级路径：没有可识别价格时，按字号把文本框分两簇——
    大字号 = 菜名，小字号 = 简介/档口，再按 y 距离归属。
    """
    if not leftovers:
        return []
    heights = sorted(b.h for b in leftovers)
    big_cut = heights[min(len(heights) - 1, int(len(heights) * 0.6))]
    names = [b for b in leftovers if b.h >= big_cut]
    smalls = [b for b in leftovers if b.h < big_cut]
    names.sort(key=lambda b: b.cy)

    out: list[DishObservation] = []
    for i, nb in enumerate(names):
        bottom = names[i + 1].y0 if i + 1 < len(names) else img_h
        desc_boxes = [b for b in smalls if nb.y1 - 2 <= b.cy <= bottom]
        stall, desc = None, []
        for b in sorted(desc_boxes, key=lambda b: b.cy):
            t = _clean(b.text)
            if not t:
                continue
            if stall is None and STALL_HINT.search(t) and len(t) <= 16:
                stall = t
            else:
                desc.append(t)
        out.append(DishObservation(
            name=_clean(nb.text), price=None, stall=stall, desc=desc,
            frame_index=frame_index, frame_path=frame_path,
            name_box=_box_dict(nb), price_box=None,
            score=nb.score, page=page,
        ))
    return [o for o in out if o.name]


def _price_value(text: str) -> float | None:
    m = re.search(r"\d{1,4}(\.\d{1,2})?", text.replace(" ", ""))
    if not m:
        return None
    try:
        v = float(m.group(0))
    except ValueError:
        return None
    return v if 0 < v <= 999 else None
