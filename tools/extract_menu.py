#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
今天吃森么 · 商家菜单录屏 → dishes CSV 草稿

用法（在本机 Windows 上，Python 用 py）：
    py tools/extract_menu.py <视频.mp4> [-o out/] [--sample-fps 1] [--start-id 1]

产物（全部落在 out/ 下）：
    menu_draft.csv      可直接喂 tools/check_menu.py 的 16 字段草稿
    review.json         每道菜的 OCR 证据（帧号、坐标、置信度、原文）
    frames/             抽出来的帧（复核时对照看）
    _timing.json        各阶段耗时与保留帧统计

依赖（真实外部库，本文件只做编排）：
    ffmpeg / ffprobe    抽帧 + 模糊度
    RapidOCR            OCR（Apache-2.0）
    OpenCV              Laplacian 锐度
    imagehash           dHash 去重
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from menu_extract import fields, frames, layout, merge, ocr  # noqa: E402

# 本机 ffmpeg 装在 D:\toor\tools\ffmpeg，不走 PATH 也能跑
FFMPEG_FALLBACK = Path("D:/toor/tools/ffmpeg/bin")


def find_tool(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    exe = FFMPEG_FALLBACK / f"{name}.exe"
    if exe.exists():
        return str(exe)
    raise frames.FfmpegMissing(
        f"找不到 {name}。请安装 ffmpeg（本机默认路径 {FFMPEG_FALLBACK}）")


def _dish_names(obs: list[layout.DishObservation]) -> set[str]:
    return {merge.normalize_name(o.name) for o in obs if o.name}


def _dedup_by_text(kept: list[int],
                   per_frame: dict[int, list[ocr.Box]],
                   img_w: int, img_h: int) -> tuple[list[int], list[int]]:
    """
    文本层去重（本项目关键业务逻辑）：
    按时间顺序走一遍帧，维护「已见过的菜品名集合」。
    一屏只要带来**全新的菜名**就保留；否则丢弃（那只是同一屏的重复采样）。

    为什么必须放在 OCR 之后：录屏是滚动的，相邻两屏共享一半的菜，
    dHash 距离小到会被误判重复；但只要这一屏出现了此前没有的菜名，
    它就有信息量，不能丢。
    """
    seen: set[str] = set()
    out: list[int] = []
    dropped: list[int] = []
    for idx in kept:
        boxes = per_frame.get(idx, [])
        obs = layout.parse_frame(boxes, img_w, img_h, idx, "")
        names = _dish_names(obs)
        new_names = names - seen
        if out and not new_names:
            dropped.append(idx)
            continue
        seen |= names
        out.append(idx)
    return out, dropped


def run(video: Path, out: Path, sample_fps: float, start_id: int,
        max_width: int) -> int:
    t0 = time.time()
    work = out / "_work"
    frames_dir = out / "frames"
    cache_dir = work / "ocr_cache"
    work.mkdir(parents=True, exist_ok=True)
    frames_dir.mkdir(parents=True, exist_ok=True)

    ffmpeg, ffprobe = find_tool("ffmpeg"), find_tool("ffprobe")

    print(f"[1/5] 抽帧 {sample_fps}fps ...", flush=True)
    fs = frames.extract_frames(video, frames_dir, ffmpeg, ffprobe,
                               sample_fps=sample_fps, max_width=max_width)
    print(f"      采样 {len(fs.frames)} 帧 → 模糊/精确重复粗筛后 {len(fs.kept)} 帧", flush=True)

    print("[2/5] OCR ...", flush=True)
    eng = ocr.OcrEngine(cache_dir)
    per_frame: dict[int, list[ocr.Box]] = {}
    for i, idx in enumerate(fs.kept, 1):
        per_frame[idx] = eng.boxes(Path(fs.frames[idx].path))
        if i % 5 == 0 or i == len(fs.kept):
            print(f"      {i}/{len(fs.kept)}", flush=True)

    # 文本层去重：dHash 只能识别「完全同一屏」，滚动后的新屏必须靠
    # 「这一屏有没有带来新菜品」来判定——这是本管线的关键正确性所在。
    kept, dropped = _dedup_by_text(fs.kept, per_frame, fs.width, fs.height)
    if dropped:
        print(f"      文本层去重：{len(fs.kept)} → {len(kept)} 帧"
              f"（{len(dropped)} 帧无新增菜品）", flush=True)
    fs.kept = kept
    for idx in kept:
        src = Path(fs.frames[idx].path)
        dst = frames_dir / f"keep_{idx:04d}.png"
        if not dst.exists():
            shutil.copyfile(src, dst)

    print("[3/5] 版面重组 ...", flush=True)
    obs_all: list[layout.DishObservation] = []
    for idx in fs.kept:
        obs_all.extend(layout.parse_frame(per_frame[idx], fs.width, fs.height,
                                          idx, fs.frames[idx].path))

    print("[4/5] 多帧归并 ...", flush=True)
    dishes = merge.merge(obs_all)

    print("[5/5] 字段推断 + 写出 ...", flush=True)
    rows = fields.build_rows(dishes, start_id=start_id)
    csv_path = out / "menu_draft.csv"
    review_path = out / "review.json"
    fields.write_csv(rows, csv_path)
    fields.write_review(rows, review_path, extra={
        "video": str(video),
        "video_meta": {"width": fs.width, "height": fs.height,
                       "fps": round(fs.fps, 3), "duration": round(fs.duration, 2)},
        "frame_stats": {"sampled": len(fs.frames), "kept": len(fs.kept),
                        "answer_frames": [f"keep_{i:04d}.png" for i in fs.kept]},
    })

    timing = {
        "elapsed_s": round(time.time() - t0, 2),
        "frames": {"sampled": len(fs.frames), "kept": len(fs.kept)},
        "observations": len(obs_all),
        "dishes": len(dishes),
        "blank": sum(1 for r in rows if not r.fields.get("price")),
    }
    (work / "_timing.json").write_text(
        json.dumps(timing, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"\n识别到 {len(dishes)} 道菜 → {csv_path}")
    print(f"证据清单 → {review_path}")
    print(f"耗时 {timing['elapsed_s']}s")
    if timing["blank"]:
        print(f"⚠ {timing['blank']} 道菜没有价格（CSV 里 price 为空，check_menu.py 会报错，需手填）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(
        description="商家菜单录屏 MP4 → dishes 16 字段 CSV 草稿")
    ap.add_argument("video", type=Path, help="菜单录屏 MP4")
    ap.add_argument("-o", "--out", type=Path, default=Path("out/menu"),
                    help="产物目录，默认 out/menu")
    ap.add_argument("--sample-fps", type=float, default=1.0,
                    help="抽帧频率，默认 1（录屏菜谱通常够了，慢滚动可调 2）")
    ap.add_argument("--start-id", type=int, default=1, help="起始编号，默认 1 → d001")
    ap.add_argument("--max-width", type=int, default=1080,
                    help="OCR 前缩放上限，默认 1080")
    args = ap.parse_args()

    if not args.video.exists():
        print(f"[错误] 找不到视频: {args.video}", file=sys.stderr)
        return 2
    try:
        return run(args.video, args.out, args.sample_fps, args.start_id,
                   args.max_width)
    except frames.FfmpegMissing as exc:
        print(f"[错误] {exc}", file=sys.stderr)
        return 3


if __name__ == "__main__":
    raise SystemExit(main())
