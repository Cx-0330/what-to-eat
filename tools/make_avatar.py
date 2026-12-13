#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把用户提供的角色图处理成微信可直接上传的小程序头像。

输入图实测特征:
    137x128 PNG，RGBA 但 alpha 全 255 —— 背景不是透明的，是实色 #1E1E1F，
    占 66.7%。非正方形，小于微信建议的 144x144。

关键发现（决定了算法）:
    图中有 2 个小连通块 (x[44-50]y[94-109]、x[82-87]y[95-107]，各约 60px)
    与边缘背景色相同，但不与图像边缘连通 —— 这是角色身体与勺子/叉子之间的
    真实缝隙，透视到了背景。只做「从边缘 flood fill」会留下这两块黑三角。
    但眼镜镜片也是深色 (42,48,51)，同样不连通，直接全局抠就会挖掉眼睛。

    所以采用两步法：
      1) 从边缘 flood fill（保准主体轮廓，绝不会挖到内部）
      2) 全局兜底：只抠「小而暗且贴边的不连通块」，镜片面积远大于阈值，安全

Pillow 仅用于离线生成素材，不进入小程序运行时。

用法:
    py make_avatar.py <源图路径>
"""
from __future__ import annotations

import argparse
import sys
from collections import deque
from pathlib import Path

from PIL import Image, ImageFilter

CANVAS = 144          # 微信建议尺寸 144x144
CONTENT_MAX = 140     # 内容最大边长（留 2px 边距）
BG_TOL = 46           # 边缘 flood fill 容差
ISLAND_TOL = 12       # 内部孤岛判定容差（实测分界点：12 只抓到缝隙，
                      # 16 就会开始吞眼镜镜片，必须卡在 12）
ISLAND_MAX = 200      # 孤岛面积上限（实测缝隙块 45~67px，镜片大得多）
EDGE_BAND = 3         # 边缘 de-matte 过渡带宽度


def color_dist(a, b) -> int:
    return max(abs(a[0] - b[0]), abs(a[1] - b[1]), abs(a[2] - b[2]))


def detect_bg_color(img: Image.Image):
    """四角投票确定背景色。"""
    w, h = img.size
    corners = [img.getpixel((0, 0)), img.getpixel((w - 1, 0)),
               img.getpixel((0, h - 1)), img.getpixel((w - 1, h - 1))]
    return max(set(corners), key=corners.count)


def components(pred, w, h):
    """返回 4-邻接连通分量列表（每个是点集）。"""
    seen = [[False] * w for _ in range(h)]
    out = []
    for y in range(h):
        for x in range(w):
            if pred(x, y) and not seen[y][x]:
                seen[y][x] = True
                q = deque([(x, y)])
                pts = []
                while q:
                    cx, cy = q.popleft()
                    pts.append((cx, cy))
                    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        nx, ny = cx + dx, cy + dy
                        if 0 <= nx < w and 0 <= ny < h \
                                and pred(nx, ny) and not seen[ny][nx]:
                            seen[ny][nx] = True
                            q.append((nx, ny))
                out.append(pts)
    return out


def build_bgmask(img: Image.Image, bg):
    """
    两步法，返回背景点集。

    坑（实测踩过）: 若两步都用宽容差 46，身体与餐具间的缝隙孤岛会和周围
    偏暗的绿色身体像素连成一整块，面积超过阈值后被当成"镜片"跳过，结果
    身上留下两块黑色三角形。所以孤岛检测必须用独立的严格容差。
    """
    w, h = img.size
    px = img.load()

    # --- 第 1 步：宽容差 flood fill，只认与图像四边连通的外部背景 ---
    loose = components(lambda x, y: color_dist(px[x, y], bg) <= BG_TOL, w, h)
    loose.sort(key=len, reverse=True)
    bgmask = set()
    if loose and len(loose[0]) > (w * h) * 0.15:
        bgmask.update(loose[0])

    # --- 第 2 步：严格容差找孤岛，抠掉身体与餐具间的缝隙 ---
    strict = components(lambda x, y: color_dist(px[x, y], bg) <= ISLAND_TOL, w, h)
    for comp in strict:
        if len(comp) > ISLAND_MAX:
            continue                 # 太大，可能是眼镜镜片，保留
        if bgmask.intersection(comp):
            continue                 # 已属于外部背景，无需重复
        bgmask.update(comp)

    return bgmask


def cutout(img: Image.Image):
    """抠背景，返回 (RGBA 前景, 背景色)。"""
    img = img.convert("RGB")
    w, h = img.size
    bg = detect_bg_color(img)
    bgmask = build_bgmask(img, bg)
    px = img.load()

    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    opx = out.load()

    for y in range(h):
        for x in range(w):
            if (x, y) not in bgmask:
                opx[x, y] = (px[x, y][0], px[x, y][1], px[x, y][2], 255)

    # 边缘 de-matte：P = a*F + (1-a)*B  →  F = B + (P-B)/a
    def near_bg(x, y, band):
        for dx in range(-band, band + 1):
            for dy in range(-band, band + 1):
                nx, ny = x + dx, y + dy
                if 0 <= nx < w and 0 <= ny < h and (nx, ny) in bgmask:
                    return True
        return False

    for y in range(h):
        for x in range(w):
            if (x, y) in bgmask or not near_bg(x, y, EDGE_BAND):
                continue
            r, g, b, _ = opx[x, y]
            d = color_dist((r, g, b), bg)
            alpha = max(0, min(255, int(d * 255 / (BG_TOL + 26))))
            if alpha == 0:
                opx[x, y] = (0, 0, 0, 0)
                continue
            ra = alpha / 255.0
            if ra > 0.06:
                nr = min(255, max(0, int(bg[0] + (r - bg[0]) / ra)))
                ng = min(255, max(0, int(bg[1] + (g - bg[1]) / ra)))
                nb = min(255, max(0, int(bg[2] + (b - bg[2]) / ra)))
                opx[x, y] = (nr, ng, nb, alpha)

    out.putalpha(out.getchannel("A").filter(ImageFilter.GaussianBlur(0.5)))
    return out, bg


def fit_on_canvas(fg: Image.Image, bgcolor=None) -> Image.Image:
    """等比缩放并居中到 CANVAS 画布。"""
    bbox = fg.getbbox()
    if bbox:
        fg = fg.crop(bbox)
    w, h = fg.size
    scale = CONTENT_MAX / max(w, h)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    fg = fg.resize((nw, nh), Image.LANCZOS)

    canvas = Image.new("RGBA", (CANVAS, CANVAS),
                       (0, 0, 0, 0) if bgcolor is None else bgcolor + (255,))
    canvas.paste(fg, ((CANVAS - nw) // 2, (CANVAS - nh) // 2), fg)
    return canvas


def main() -> int:
    ap = argparse.ArgumentParser(description="生成 144x144 小程序头像")
    ap.add_argument("src", type=Path, help="源图路径")
    ap.add_argument("--out", type=Path,
                    default=Path(__file__).resolve().parent.parent / "data" / "avatar")
    args = ap.parse_args()

    if not args.src.exists():
        print(f"[错误] 找不到文件: {args.src}", file=sys.stderr)
        return 1

    args.out.mkdir(parents=True, exist_ok=True)
    src = Image.open(args.src)
    print(f"源图: {args.src.name}  {src.size[0]}x{src.size[1]}  {src.mode}")

    fg, bg = cutout(src)
    print(f"背景色: {bg}")

    outputs = {
        "头像-透明底.png": fit_on_canvas(fg, None),
        "头像-深灰底.png": fit_on_canvas(fg, bg),
        "头像-米白底.png": fit_on_canvas(fg, (246, 243, 238)),
    }

    for name, img in outputs.items():
        save = img if "透明" in name else img.convert("RGB")
        p = args.out / name
        save.save(p, "PNG", optimize=True)
        print(f"  {name:20s} {save.size[0]}x{save.size[1]}  "
              f"{p.stat().st_size / 1024:6.1f} KB")

    print(f"\n输出目录: {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
