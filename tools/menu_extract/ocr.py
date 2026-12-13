#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
模块 2/5 · OCR

外部依赖：RapidOCR（Apache-2.0，https://github.com/RapidAI/RapidOCR）
  同一批 PaddleOCR 模型的 ONNX 版，离线 CPU 可跑，中文识别实测 0.99+。
  本模块只负责：把 PNG → 文本框（文字/坐标/置信度），并做**每屏缓存**。

为什么带缓存：录屏抽帧后同一屏可能保留多帧，重跑调试也反复 OCR 同批图片。
缓存键 = 图片文件内容 sha1 + 引擎参数，避免改了裁剪参数还读旧缓存。
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
from dataclasses import dataclass, asdict
from pathlib import Path


@dataclass
class Box:
    text: str
    score: float
    x0: float
    y0: float
    x1: float
    y1: float

    @property
    def cx(self) -> float:
        return (self.x0 + self.x1) / 2

    @property
    def cy(self) -> float:
        return (self.y0 + self.y1) / 2

    @property
    def h(self) -> float:
        return self.y1 - self.y0


def _file_key(path: Path, tag: str) -> str:
    h = hashlib.sha1(path.read_bytes()).hexdigest()
    return hashlib.sha1(f"{h}|{tag}".encode()).hexdigest()


class OcrEngine:
    """RapidOCR 的薄封装：结果按图片内容缓存到 JSON。"""

    def __init__(self, cache_dir: Path | None = None, lang: str = "ch"):
        from rapidocr import RapidOCR  # 外部依赖，延迟导入便于缺包时给友好提示
        self._engine = RapidOCR()
        self._tag = f"rapidocr|{lang}"
        self._cache_dir = Path(cache_dir) if cache_dir else None
        if self._cache_dir:
            self._cache_dir.mkdir(parents=True, exist_ok=True)

    def boxes(self, image: Path) -> list[Box]:
        cache_path = None
        if self._cache_dir is not None:
            cache_path = self._cache_dir / ( _file_key(image, self._tag) + ".json")
            if cache_path.exists():
                raw = json.loads(cache_path.read_text(encoding="utf-8"))
                return [Box(**b) for b in raw]

        res = self._engine(str(image))
        out: list[Box] = []
        # rapidocr 返回 txts/scores/boxes；boxes 是 numpy 数组，
        # 不能用 `or ()` 兜底（数组真值判断会抛 ValueError）。
        txts = getattr(res, "txts", None)
        scores = getattr(res, "scores", None)
        polys = getattr(res, "boxes", None)
        if txts is None or polys is None or len(txts) == 0:
            return out
        for i, txt in enumerate(txts):
            if not str(txt).strip():
                continue
            poly = polys[i]
            xs = [float(p[0]) for p in poly]
            ys = [float(p[1]) for p in poly]
            out.append(Box(text=str(txt).strip(),
                           score=float(scores[i]) if i < len(scores) else 0.0,
                           x0=min(xs), y0=min(ys), x1=max(xs), y1=max(ys)))
        out.sort(key=lambda b: (b.cy, b.x0))

        if cache_path is not None:
            tmp = cache_path.with_suffix(".tmp")
            tmp.write_text(json.dumps([asdict(b) for b in out], ensure_ascii=False),
                           encoding="utf-8")
            os.replace(tmp, cache_path)
        return out


def main() -> int:
    if len(sys.argv) < 2:
        print("用法: ocr.py <image> [cache_dir]")
        return 2
    eng = OcrEngine(Path(sys.argv[2]) if len(sys.argv) > 2 else None)
    for b in eng.boxes(Path(sys.argv[1])):
        print(f"{b.score:.3f}\t{int(b.x0):4d},{int(b.y0):4d}\t{b.text}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
