"""菜单录屏提取管线的分模块实现。

复用声明（全部为真实成熟外部库，本项目只写编排与菜单业务规则）：
  frames.py  —— ffmpeg / ffprobe、OpenCV、imagehash
  ocr.py     —— RapidOCR (Apache-2.0, https://github.com/RapidAI/RapidOCR)
  layout.py  —— 无外部依赖，纯菜单版面业务逻辑（本项目特有）
  merge.py   —— 无外部依赖，多帧归并业务逻辑（本项目特有）
  fields.py  —— 无外部依赖，字段推断规则 + CSV 产出，词表与 tools/check_menu.py 对齐
"""

__all__ = ["frames", "ocr", "layout", "merge", "fields"]
