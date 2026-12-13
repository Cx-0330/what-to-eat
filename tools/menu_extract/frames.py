#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
模块 1/5 · 抽帧与去重

外部依赖（全部为真实成熟库，本模块只做编排）：
  - ffmpeg / ffprobe   D:/toor/tools/ffmpeg   (抽帧，含模糊度评分)
  - OpenCV             Laplacian 方差判模糊（滚动瞬间的拖影帧）
  - imagehash          dHash 感知哈希去重

本模块自己写的只有「怎么判定两帧是否代表同一屏」这一条业务规则：
模糊度过滤 → dHash 汉明距离 → 二者都过才算新屏。
"""
from __future__ import annotations

import json
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import imagehash
import numpy as np
from PIL import Image


@dataclass
class Frame:
    index: int            # 在采样序列里的序号
    path: str             # 落盘 PNG
    t: float              # 原视频时间戳（秒）
    sharpness: float      # Laplacian 方差
    phash: str            # dHash 十六进制
    is_new: bool = True   # 是否被判定为一屏新画面
    dup_of: int | None = None


@dataclass
class FrameSet:
    video: str
    width: int
    height: int
    fps: float
    duration: float
    sample_fps: float
    frames: list[Frame] = field(default_factory=list)
    kept: list[int] = field(default_factory=list)      # 保留帧的 index

    def to_dict(self) -> dict:
        return {
            "video": self.video,
            "width": self.width, "height": self.height,
            "fps": round(self.fps, 3), "duration": round(self.duration, 2),
            "sample_fps": self.sample_fps,
            "total_frames": len(self.frames),
            "kept_frames": len(self.kept),
            "frames": [
                {
                    "index": f.index, "t": round(f.t, 3), "path": Path(f.path).name,
                    "sharpness": round(f.sharpness, 2), "phash": f.phash,
                    "is_new": f.is_new, "dup_of": f.dup_of,
                }
                for f in self.frames
            ],
        }


class FfmpegMissing(RuntimeError):
    pass


def _run(cmd: list[str]) -> tuple[int, bytes, bytes]:
    """子进程执行，不用管道捕获时走文件；这里 ffprobe/ffmpeg 输出很小，直接通信。"""
    p = subprocess.run(cmd, capture_output=True)
    return p.returncode, p.stdout, p.stderr


def probe(video: Path, ffprobe: str) -> dict:
    """用 ffprobe 读分辨率/帧率/时长。"""
    cmd = [ffprobe, "-v", "error", "-select_streams", "v:0",
           "-show_entries", "stream=width,height,avg_frame_rate,nb_frames",
           "-show_entries", "format=duration",
           "-of", "json", str(video)]
    code, out, err = _run(cmd)
    if code != 0:
        raise FfmpegMissing(f"ffprobe 读取失败：{err.decode('utf-8', 'replace')}")
    j = json.loads(out.decode("utf-8"))
    s = j["streams"][0]
    num, den = s.get("avg_frame_rate", "0/1").split("/")
    fps = float(num) / float(den) if float(den) else 0.0
    return {
        "width": int(s["width"]), "height": int(s["height"]),
        "fps": fps, "duration": float(j["format"]["duration"]),
    }


def sharpness_of(path: Path) -> float:
    """Laplacian 方差：越低越糊。滚动拖影帧会明显偏低。"""
    img = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if img is None:
        return 0.0
    return float(cv2.Laplacian(img, cv2.CV_64F).var())


def extract_frames(
    video: Path,
    out_dir: Path,
    ffmpeg: str,
    ffprobe: str,
    sample_fps: float = 1.0,
    max_width: int = 1080,
) -> FrameSet:
    """按 sample_fps 抽帧，缩放不超过 max_width（OCR 精度与速度的平衡点）。"""
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("f_*.png"):
        old.unlink()

    info = probe(video, ffprobe)
    scale = min(1.0, max_width / max(1, info["width"]))
    vf = f"fps={sample_fps},scale=iw*{scale:.6f}:-2" if scale < 1.0 else f"fps={sample_fps}"

    cmd = [ffmpeg, "-y", "-v", "error", "-i", str(video),
           "-vf", vf, "-qscale:v", "2", str(out_dir / "f_%04d.png")]
    code, _, err = _run(cmd)
    if code != 0:
        raise FfmpegMissing(f"ffmpeg 抽帧失败：{err.decode('utf-8', 'replace')}")

    fs = FrameSet(video=str(video), width=int(info["width"] * scale),
                  height=info["height"], fps=info["fps"],
                  duration=info["duration"], sample_fps=sample_fps)

    for i, p in enumerate(sorted(out_dir.glob("f_*.png"))):
        fs.frames.append(Frame(
            index=i, path=str(p), t=i / sample_fps,
            sharpness=sharpness_of(p),
            phash=str(imagehash.dhash(Image.open(p).convert("L"), hash_size=8)),
        ))

    _mark_duplicates(fs)
    return fs


def _mark_duplicates(fs: FrameSet, blur_ratio: float = 0.35,
                     exact_hamming: int = 2) -> None:
    """
    业务规则（本项目特有，非通用能力）：

    1. **模糊度粗筛**：锐度低于「全片中位数 × blur_ratio」的帧是滚动拖影，
       直接丢弃（滚动瞬间的字是叠影，OCR 出来是废字，必须丢）。
    2. **精确重复粗筛**：dHash 汉明距离 <= exact_hamming（默认 2）才算
       确定同一屏 —— 录屏里同一屏常常连着好几帧，这些能可靠去掉。
    3. **剩下的交给文本层**（见 pipeline._dedup_by_text）：菜单是深色底
       同排版，滚动后出现新菜的帧 dHash 距离常常只有 3–6，纯哈希会把它
       当成重复整屏吃掉——这是最危险的漏检。所以这里只做保守粗筛，
       汉明距离 > exact_hamming 的一律先保留，再由 OCR 文本是否带来新菜
       来定夺。
    """
    if not fs.frames:
        return
    med = float(np.median([f.sharpness for f in fs.frames])) or 1.0
    blur_cut = med * blur_ratio

    kept_hashes: list[tuple[int, imagehash.ImageHash]] = []
    for f in fs.frames:
        if f.sharpness < blur_cut:
            f.is_new = False
            f.dup_of = -1                      # -1 表示「糊，不是重复」
            continue
        mine = imagehash.hex_to_hash(f.phash)
        dup = None
        for k_idx, k_hash in kept_hashes:
            if mine - k_hash <= exact_hamming:
                dup = k_idx
                break
        if dup is not None:
            f.is_new = False
            f.dup_of = dup
            continue
        kept_hashes.append((f.index, mine))
        fs.kept.append(f.index)


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("用法: frames.py <video> <out_dir> [sample_fps]")
        raise SystemExit(2)
    fs = extract_frames(Path(sys.argv[1]), Path(sys.argv[2]),
                        ffmpeg="ffmpeg", ffprobe="ffprobe",
                        sample_fps=float(sys.argv[3]) if len(sys.argv) > 3 else 1.0)
    print(json.dumps(fs.to_dict()["kept_frames"], ensure_ascii=False))
