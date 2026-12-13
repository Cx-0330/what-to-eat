#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
菜单录屏提取管线 · 回归测试（纯标准库，不联网，不需要视频）

跑法：
    py tools/test_extract_menu.py

为什么是这套断言：本管线开发中真实踩过 6 个 bug，每一个都会**静默**产出一份
看起来合法、实际是错的 CSV。这里的每条断言对应一个真 bug，防止回退。
"""
from __future__ import annotations

import csv
import io
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from menu_extract import fields, layout, merge, ocr  # noqa: E402

PASS, FAIL = 0, 0
FAILURES: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ok  {name}")
    else:
        FAIL += 1
        FAILURES.append(f"{name} — {detail}")
        print(f"  FAIL {name}  {detail}")


def B(text, x0, y0, x1, y1, score=0.99):
    return ocr.Box(text=text, score=score, x0=x0, y0=y0, x1=x1, y1=y1)


# ---------------------------------------------------------------- 用例素材

def menu_boxes() -> list[ocr.Box]:
    """两菜一页，标准排版：菜名 / 价格 / 简介 / 档口。"""
    return [
        B("宫保鸡丁", 56, 160, 260, 212),
        B("16元", 900, 168, 1010, 210),
        B("花生现炒 微辣下饭", 58, 224, 380, 262, 0.95),
        B("川湘窗口", 58, 268, 190, 296, 0.91),
        B("番茄炒蛋", 56, 320, 260, 372),
        B("10元", 900, 328, 1000, 370),
        B("酸甜开胃 老少皆宜", 58, 384, 400, 422, 0.96),
        B("家常窗口", 58, 428, 190, 456, 0.92),
    ]


def test_layout_basics() -> None:
    print("\n[1] 版面重组：价格锚 → 菜名/简介/档口")
    obs = layout.parse_frame(menu_boxes(), 1080, 1920, 0, "f0.png")
    check("识别出 2 道菜", len(obs) == 2, f"实际 {len(obs)}")
    check("菜名正确", [o.name for o in obs] == ["宫保鸡丁", "番茄炒蛋"],
          str([o.name for o in obs]))
    check("价格正确", [o.price for o in obs] == [16.0, 10.0],
          str([o.price for o in obs]))
    check("档口归位", [o.stall for o in obs] == ["川湘窗口", "家常窗口"],
          str([o.stall for o in obs]))
    check("简介归位", obs[0].desc == ["花生现炒 微辣下饭"], str(obs[0].desc))


def test_edge_clip() -> None:
    """BUG#1：滚动裁切帧的废字必须丢弃，否则「西芦百合」混进菜品列表。"""
    print("\n[2] 边缘裁切：半截字不进结果")
    boxes = menu_boxes() + [B("西芦百合", 56, 1900, 260, 1952)]
    obs = layout.parse_frame(boxes, 1080, 1920, 0, "f0.png")
    names = [o.name for o in obs]
    check("底部半截字被丢弃", "西芦百合" not in names, str(names))
    check("正常菜不受影响", "宫保鸡丁" in names and "番茄炒蛋" in names, str(names))


def test_desc_boundary() -> None:
    """BUG#2：简介不能吞掉下一道菜的名字（d008 曾混入「糖醋里脊」）。"""
    print("\n[3] 简介纵向边界：不越过下一道菜")
    boxes = [
        B("黄焖鸡米饭", 56, 160, 300, 212),
        B("17元", 900, 168, 1010, 210),
        B("砂锅现炖 送米饭", 58, 224, 380, 262, 0.95),
        # 下一道菜已经在画面里，紧贴上一道的简介区
        B("糖醋里脊", 56, 300, 260, 352),
        B("19元", 900, 308, 1000, 350),
    ]
    obs = layout.parse_frame(boxes, 1080, 1920, 0, "f0.png")
    first = [o for o in obs if o.name == "黄焖鸡米饭"][0]
    check("简介不含下一道菜名", "糖醋里脊" not in " ".join(first.desc),
          str(first.desc))
    check("两道菜都识别", len(obs) == 2, str([o.name for o in obs]))


def test_fake_name_gate() -> None:
    """BUG#3：被裁掉菜名处只剩简介/档口名时，不能当成一道新菜被收进来。"""
    print("\n[4] 假菜名闸门：简介/档口名不是菜")
    boxes = [
        B("鱼香肉丝", 56, 160, 260, 212),
        B("15元", 900, 168, 1010, 210),
        B("花生现炒 微辣下饭", 58, 224, 380, 262),   # 带空格 → 简介
        B("川湘窗口", 58, 268, 190, 296),            # 档口名
    ]
    obs = layout.parse_frame(boxes, 1080, 1920, 0, "f0.png")
    names = [o.name for o in obs]
    check("只识别出 1 道菜", len(obs) == 1, str(names))
    check("菜名是鱼香肉丝", names == ["鱼香肉丝"], str(names))


def test_merge() -> None:
    """多帧归并：同名跨屏合并，近似名合并，证据帧取高置信。"""
    print("\n[5] 多帧归并")
    a = layout.parse_frame(menu_boxes(), 1080, 1920, 0, "f0.png")[0]
    b = layout.parse_frame(menu_boxes(), 1080, 1920, 5, "f5.png")[0]
    b.score = 0.80
    d = merge.merge([a, b])
    check("同名合并成 1 道", len(d) == 1, f"{len(d)} 道")
    check("出现次数=2", d[0].seen == 2, str(d[0].seen))
    check("证据帧取高置信那个", d[0].best.frame_index == 0,
          f"best={d[0].best.frame_index}")

    # 近似名：OCR 把「宫保鸡丁」认成「宫保鸡了」，应合并而不是造两道菜
    c = layout.parse_frame(menu_boxes(), 1080, 1920, 1, "f1.png")[0]
    c.name = "宫保鸡了"
    d2 = merge.merge([a, c])
    check("近似名合并", len(d2) == 1, f"{len(d2)} 道：{[x.name for x in d2]}")


def test_field_rules() -> None:
    """BUG#4/#5：下饭≠主食；饺子肉馅≠素菜。"""
    print("\n[6] 字段推断规则")
    obs = layout.parse_frame([
        B("干煸豆角", 56, 160, 260, 212),
        B("12元", 900, 168, 1000, 210),
        B("煸香下饭微辣", 58, 224, 340, 262),
        B("家常窗口", 58, 268, 190, 296),
    ], 1080, 1920, 0, "f0.png")
    dish = merge.merge(obs)[0]
    check("「下饭」不判成主食饭", fields.infer_staple(dish) != "饭",
          fields.infer_staple(dish))
    check("豆角判素菜", fields.infer_meat(dish) == "素", fields.infer_meat(dish))
    check("辣味被识别", fields.infer_spicy(dish) == 1, str(fields.infer_spicy(dish)))

    obs2 = layout.parse_frame([
        B("猪肉白菜饺子", 56, 160, 320, 212),
        B("14元", 900, 168, 1000, 210),
        B("手工现包12只", 58, 224, 340, 262),
        B("面食窗口", 58, 268, 190, 296),
    ], 1080, 1920, 0, "f0.png")
    d2 = merge.merge(obs2)[0]
    check("猪肉饺子不判素菜", fields.infer_meat(d2) == "荤", fields.infer_meat(d2))


def test_csv_contract() -> None:
    """BUG#6：CSV 必须能被 check_menu.py 接受，且不带 CRLF 警告。"""
    print("\n[7] CSV 契约（对齐 tools/check_menu.py）")
    obs = layout.parse_frame(menu_boxes(), 1080, 1920, 0, "f0.png")
    dishes = merge.merge(obs)
    rows = fields.build_rows(dishes)
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "draft.csv"
        fields.write_csv(rows, p)
        raw = p.read_bytes()
        check("无 BOM", not raw.startswith(b"\xef\xbb\xbf"))
        check("无 CRLF（避免 check_menu 警告）", b"\r\n" not in raw,
              f"CRLF={raw.count(b'\r\n')}")
        text = raw.decode("utf-8")
        reader = csv.DictReader(io.StringIO(text))
        check("列名与 check_menu 完全一致",
              reader.fieldnames == fields.COLS, str(reader.fieldnames))
        got = list(reader)
        check("行数正确", len(got) == 2, str(len(got)))
        check("id 形如 d001", all(r["id"].startswith("d") and r["id"][1:].isdigit()
                                for r in got), str([r["id"] for r in got]))
        check("tags 全在词表内",
              all(t in fields.TAG_VOCAB for r in got
                  for t in r["tags"].split("|") if t),
              str([r["tags"] for r in got]))
        check("meat 合法", all(r["meat"] in {"荤", "素", "荤素"} for r in got),
              str([r["meat"] for r in got]))
        check("staple 合法", all(r["staple"] in {"饭", "面", "粉", "粥", "无"}
                                for r in got), str([r["staple"] for r in got]))
        check("price 是数字", all(float(r["price"]) > 0 for r in got),
              str([r["price"] for r in got]))


def test_review_evidence() -> None:
    """证据链：每道菜都要能回查到帧号与坐标。"""
    print("\n[8] 证据链")
    obs = layout.parse_frame(menu_boxes(), 1080, 1920, 3, "f3.png")
    dishes = merge.merge(obs)
    rows = fields.build_rows(dishes)
    for r in rows:
        ev = r.to_dict()["evidence"]
        check(f"{r.fields['name']} 有帧号", ev["best_frame"] == 3, str(ev["best_frame"]))
        check(f"{r.fields['name']} 有名框", bool(ev["name_box"]), str(ev["name_box"]))
        check(f"{r.fields['name']} 有置信度", 0 < ev["ocr_score"] <= 1,
              str(ev["ocr_score"]))


def test_vocab_sync() -> None:
    """词表唯一真源是 check_menu.py，这里必须完全一致。"""
    print("\n[9] 词表与 check_menu.py 同步")
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "check_menu", Path(__file__).resolve().parent / "check_menu.py")
    cm = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cm)
    check("TAG_VOCAB 一致", fields.TAG_VOCAB == cm.TAG_VOCAB,
          str(fields.TAG_VOCAB ^ cm.TAG_VOCAB))
    check("COLS 与 ALLOWED_COLS 一致（字段顺序含必填在前）",
          fields.COLS == cm.ALLOWED_COLS,
          f"我的={fields.COLS} / check={cm.ALLOWED_COLS}")


def main() -> int:
    print("=" * 62)
    print("菜单录屏提取管线 · 回归测试")
    print("=" * 62)
    test_layout_basics()
    test_edge_clip()
    test_desc_boundary()
    test_fake_name_gate()
    test_merge()
    test_field_rules()
    test_csv_contract()
    test_review_evidence()
    test_vocab_sync()

    print("\n" + "=" * 62)
    if FAIL:
        print(f"[失败] {FAIL} 条不通过 / 共 {PASS + FAIL} 条")
        for f in FAILURES:
            print(f"  ✗ {f}")
        return 1
    print(f"[通过] {PASS} 条断言全部通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
