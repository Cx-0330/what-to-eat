#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
模块 4/5 · 多帧归并

录屏里同一道菜会在多屏重复出现（滚动时上下两屏重叠、停在半屏等）。
本模块把「一屏一道菜」的观测按菜名归并成**唯一菜品**，并保留证据：
第一次出现（最清晰的）那一帧、价格众数、出现次数。

归并规则（业务逻辑，非通用能力）：
  1. 名称归一：去空白、去标点、全角转半角、统一大小写；
  2. 完全同名 → 同一道菜；
  3. 近似名（归一后 Levenshtein 距离 <= 1 且长度 >= 3）→ 同一道菜，
     取出现次数最多、置信度最高的写法作为正式名；
  4. 价格取众数；众数并列取较高置信度那屏的价格；
  5. 证据帧取「首次出现且置信度最高」的那一屏。
"""
from __future__ import annotations

import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass, field

from .layout import DishObservation


@dataclass
class Dish:
    name: str
    price: float | None
    stall: str | None
    desc: list[str]
    observations: list[DishObservation] = field(default_factory=list)
    variants: list[str] = field(default_factory=list)

    @property
    def first_frame(self) -> int:
        return min(o.frame_index for o in self.observations)

    @property
    def best(self) -> DishObservation:
        """证据帧：先按置信度降序，再按首次出现，取最优。"""
        return max(self.observations, key=lambda o: (o.score, -o.frame_index))

    @property
    def seen(self) -> int:
        return len(self.observations)

    def to_dict(self) -> dict:
        b = self.best
        return {
            "name": self.name, "price": self.price, "stall": self.stall,
            "desc": self.desc, "seen": self.seen, "variants": self.variants,
            "first_frame": self.first_frame, "best_frame": b.frame_index,
            "best_frame_path": b.frame_path,
            "name_box": b.name_box, "price_box": b.price_box,
            "score": round(b.score, 4), "page": b.page,
        }


def normalize_name(name: str) -> str:
    t = unicodedata.normalize("NFKC", name)
    t = "".join(ch for ch in t if ch.isalnum())
    return t.lower()


def _lev(a: str, b: str) -> int:
    """标准编辑距离；菜名都很短，O(n*m) 足够。"""
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def merge(observations: list[DishObservation]) -> list[Dish]:
    groups: list[list[DishObservation]] = []
    for obs in sorted(observations, key=lambda o: (o.frame_index, o.name_box["y0"])):
        key = normalize_name(obs.name)
        if not key:
            continue
        placed = False
        for g in groups:
            gkey = normalize_name(g[0].name)
            if gkey == key or (_minlen(key, gkey) >= 3 and _lev(key, gkey) <= 1):
                g.append(obs)
                placed = True
                break
        if not placed:
            groups.append([obs])

    dishes: list[Dish] = []
    for g in groups:
        spell = Counter(o.name for o in g)
        name = spell.most_common(1)[0][0]
        prices = Counter(o.price for o in g if o.price is not None)
        price = None
        if prices:
            top = prices.most_common()
            best_n = top[0][1]
            tied = [p for p, n in top if n == best_n]
            if len(tied) == 1:
                price = tied[0]
            else:
                cand = [o for o in g if o.price in tied]
                price = max(cand, key=lambda o: o.score).price

        stalls = Counter(o.stall for o in g if o.stall)
        stall = stalls.most_common(1)[0][0] if stalls else None

        descs: list[str] = []
        for o in sorted(g, key=lambda o: (-o.score, o.frame_index)):
            for d in o.desc:
                # 同一行会被相邻多帧重复收录（「当季绿叶菜 少油」两次），
                # 归一后去重，保留首次出现的高置信写法。
                if _desc_key(d) not in {_desc_key(x) for x in descs}:
                    descs.append(d)

        dishes.append(Dish(name=name, price=price, stall=stall, desc=descs,
                           observations=g,
                           variants=[v for v, _ in spell.most_common() if v != name]))

    dishes.sort(key=lambda d: (d.first_frame, d.best.name_box["y0"]))
    return dishes


def _minlen(a: str, b: str) -> int:
    return min(len(a), len(b))


def _desc_key(text: str) -> str:
    """描述行归一（去空白标点），用于跨帧/跨屏去重同一行简介。"""
    return normalize_name(text)
