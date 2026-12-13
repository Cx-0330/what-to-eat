#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成合成电子菜单录屏 PNG 帧序列（滚动+分页），仅用于管线自测，不进小程序运行时。"""
from PIL import Image, ImageDraw, ImageFont
import os, random

FONT = 'C:/Windows/Fonts/msyh.ttc'
W, H = 1080, 1920
# 长图必须装得下全部菜品 + 页脚。早期写死 2600 时，第 16 道菜被画到边界外
# 整道消失，我还误以为是管线漏检——素材尺寸必须由内容算出来。
PAGE_H = 160 + 16 * 152 + 70 + 140

DISHES = [
    ("宫保鸡丁", "16", "川湘窗口", "花生现炒 微辣下饭"),
    ("鱼香肉丝", "15", "川湘窗口", "酸甜口 配米饭"),
    ("麻婆豆腐", "12", "川湘窗口", "麻辣鲜香 素食可选"),
    ("红烧牛肉面", "18", "面食窗口", "汤浓面弹 大块牛腩"),
    ("番茄炒蛋", "10", "家常窗口", "酸甜开胃 老少皆宜"),
    ("清炒时蔬", "8", "素食窗口", "当季绿叶菜 少油"),
    ("酸辣粉", "11", "小吃窗口", "酸辣开胃 红薯粉"),
    ("黄焖鸡米饭", "17", "家常窗口", "砂锅现炖 送米饭"),
    ("糖醋里脊", "19", "川湘窗口", "外酥里嫩 酸甜"),
    ("皮蛋瘦肉粥", "9", "早点窗口", "早餐限定 暖胃"),
    ("水煮肉片", "22", "川湘窗口", "重辣 花椒足"),
    ("西芹百合", "13", "素食窗口", "清淡爽口 降火"),
    ("猪肉白菜饺子", "14", "面食窗口", "手工现包 12只"),
    ("干煸豆角", "12", "家常窗口", "煸香下饭 微辣"),
    ("冬阴功汤面", "20", "风味窗口", "泰式酸辣 香料重"),
    ("咖喱鸡饭", "16", "风味窗口", "南洋咖喱 微辣"),
]


def build_long_image(scale=1.0):
    img = Image.new('RGB', (W, PAGE_H), '#141619')
    d = ImageDraw.Draw(img)
    try:
        f_title = ImageFont.truetype(FONT, 52)
        f_name = ImageFont.truetype(FONT, 40)
        f_price = ImageFont.truetype(FONT, 40)
        f_desc = ImageFont.truetype(FONT, 26)
        f_stall = ImageFont.truetype(FONT, 24)
    except Exception:
        f_title = f_name = f_price = f_desc = f_stall = ImageFont.load_default()

    d.text((48, 40), "二楼食堂 · 今日菜单", font=f_title, fill='#e3e5e6')
    d.line([(48, 120), (W - 48, 120)], fill='#4b6b3f', width=2)

    y = 160
    for i, (name, price, stall, desc) in enumerate(DISHES):
        d.rounded_rectangle([(36, y), (W - 36, y + 132)], radius=16, fill='#222529', outline='#2f343a')
        d.text((64, y + 18), name, font=f_name, fill='#e3e5e6')
        d.text((64, y + 78), desc, font=f_desc, fill='#9aa0a6')
        d.text((64, y + 108), stall, font=f_stall, fill='#4b6b3f')
        ptw = d.textlength(price + " 元", font=f_price)
        d.text((W - 64 - ptw, y + 30), price + " 元", font=f_price, fill='#a2d332')
        y += 152
        if i == 7:
            d.text((48, y + 10), "第 2 / 3 页", font=f_stall, fill='#4b6b3f')
            y += 70
    d.text((48, PAGE_H - 70), "第 3 / 3 页 · 价格以现场为准", font=f_stall, fill='#4b6b3f')
    if scale != 1.0:
        img = img.resize((int(W * scale), int(PAGE_H * scale)))
    return img


def make_frames(outdir):
    os.makedirs(outdir, exist_ok=True)
    long_img = build_long_image()
    view = 1500            # 可视高度
    step = 150             # 每次滚动 150px
    hold = 2               # 每次停住 2 帧（模拟录屏停顿）
    n = 0
    idx = 0
    total_scroll = PAGE_H - view
    y = 0
    offsets = []
    while y <= total_scroll:
        offsets.append(y)
        y += step
    for off in offsets:
        crop = long_img.crop((0, off, W, off + view)).resize((W, H))
        for _ in range(hold):
            crop.save(os.path.join(outdir, f"frame_{n:04d}.png"))
            n += 1
    print(f"[ok] {n} frames -> {outdir}")


if __name__ == '__main__':
    import sys
    out = sys.argv[1] if len(sys.argv) > 1 else 'inbox/_fake_frames'
    make_frames(out)
