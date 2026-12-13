#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
菜单 CSV 校验脚本 —— 纯标准库，不联网、不依赖任何第三方包。

用法:
    python check_menu.py <csv路径>
    python check_menu.py <csv路径> --vocab     # 顺便打印全部允许词表

退出码:
    0  全部通过
    1  存在错误（错误行会打印行号与原因）
"""
from __future__ import annotations

import argparse
import csv
import io
import re
import sys
from pathlib import Path

# ---------------------------------------------------------------- 字段定义

REQUIRED_COLS = [
    "id", "name", "stall", "location", "meal", "price", "spicy",
    "meat", "staple", "tags", "allergens", "calories", "available",
]
ALLOWED_COLS = REQUIRED_COLS + ["weight", "note"]

# 枚举允许值
MEAL_VALUES = {"早", "中", "晚"}
MEAT_VALUES = {"荤", "素", "荤素"}
STAPLE_VALUES = {"饭", "面", "粉", "粥", "无"}
BOOL_VALUES = {"是", "否"}

# 标签词表 —— 与 docs/02-菜单字段说明.md 严格一致
TAG_VOCAB = {
    # 口味
    "清淡", "重口", "重辣", "微辣", "酸甜", "家常", "下饭", "汤面", "热乎",
    # 体感
    "便宜", "快餐", "出餐快", "饱腹", "解馋", "聚餐",
    # 健康
    "低卡", "减脂", "凉菜",
    # 场景（2026-11-13 本人要求新增：小吃 / 甜点 / 奶茶 / 烤肉）
    "早餐", "加餐", "小吃", "甜点", "奶茶", "烤肉",
}

# 过敏原允许值（自由填写，这里只做常见值提示，不做硬限制）
COMMON_ALLERGENS = {"无", "花生", "鸡蛋", "奶", "麸质", "大豆", "鱼", "虾", "坚果"}

ID_PATTERN = re.compile(r"^d\d{3,}$")
MULTI_SEP = "|"

# ---------------------------------------------------------------- 工具函数


def eprint(*args):
    print(*args, file=sys.stderr)


def split_multi(value: str) -> list[str]:
    """按半角竖线切分多值字段，去空、去首尾空格。"""
    return [p.strip() for p in value.split(MULTI_SEP) if p.strip()]


def is_number(value: str) -> bool:
    try:
        float(value)
        return True
    except (TypeError, ValueError):
        return False


def read_csv_text(path: Path) -> tuple[str, list[str]]:
    """
    读取 CSV 文本，处理编码与 BOM。
    返回 (文本内容, 警告列表)
    """
    warnings: list[str] = []
    raw = path.read_bytes()

    # 检测 BOM
    if raw.startswith(b"\xef\xbb\xbf"):
        warnings.append("文件带 UTF-8 BOM。云开发导入要求 UTF-8，BOM 可能导致首列名变成 '\\ufeffid'")
        text = raw[3:].decode("utf-8")
    else:
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            eprint(f"[错误] 文件不是合法 UTF-8：{exc}")
            eprint("       请用 Excel「另存为 → CSV UTF-8」重新导出。")
            sys.exit(1)

    # 检测 CRLF（云端可接受，仅提示）
    if "\r\n" in text:
        warnings.append("文件使用 CRLF 换行。云开发可以解析，但建议另存时选择 Unix/UTF-8 换行")

    return text, warnings


# ---------------------------------------------------------------- 校验主体


def validate(path: Path) -> tuple[list[str], list[str], int]:
    """
    返回 (errors, warnings, 数据行数)
    """
    errors: list[str] = []
    text, warnings = read_csv_text(path)

    reader = csv.DictReader(io.StringIO(text))
    if reader.fieldnames is None:
        errors.append("文件为空或没有表头行")
        return errors, warnings, 0

    # 表头检查（首列可能因 BOM 带上 \ufeff，已在 read_csv_text 剥离）
    cols = [(c or "").strip() for c in reader.fieldnames]

    missing = [c for c in REQUIRED_COLS if c not in cols]
    if missing:
        errors.append(f"缺少必填列: {', '.join(missing)}")

    extra = [c for c in cols if c not in ALLOWED_COLS]
    if extra:
        errors.append(f"存在未定义列: {', '.join(extra)}（允许的列: {', '.join(ALLOWED_COLS)}）")

    dup_cols = {c for c in cols if cols.count(c) > 1}
    if dup_cols:
        errors.append(f"表头存在重复列名: {', '.join(sorted(dup_cols))}")

    seen_ids: dict[str, int] = {}
    row_count = 0

    for line_no, row in enumerate(reader, start=2):  # 表头是第 1 行
        # 跳过完全空行
        if not any((v or "").strip() for v in row.values() if isinstance(v, str)):
            warnings.append(f"第 {line_no} 行是空行，导入时会被忽略")
            continue

        row_count += 1
        prefix = f"第 {line_no} 行"

        def get(col: str) -> str:
            return (row.get(col) or "").strip()

        # --- id ---
        rid = get("id")
        if not rid:
            errors.append(f"{prefix}: id 为空")
        elif not ID_PATTERN.match(rid):
            errors.append(f"{prefix}: id '{rid}' 格式不对，应为 d001 这类（d + 至少3位数字）")
        else:
            if rid in seen_ids:
                errors.append(f"{prefix}: id '{rid}' 与第 {seen_ids[rid]} 行重复")
            else:
                seen_ids[rid] = line_no

        # --- 必填文本 ---
        for col in ("name", "stall", "location"):
            if not get(col):
                errors.append(f"{prefix}: {col} 为空")

        # --- meal ---
        meals = split_multi(get("meal"))
        if not meals:
            errors.append(f"{prefix}: meal 为空")
        for m in meals:
            if m not in MEAL_VALUES:
                errors.append(f"{prefix}: meal 含非法值 '{m}'，只允许 {'/'.join(sorted(MEAL_VALUES))}")

        # --- price ---
        price = get("price")
        if not price:
            errors.append(f"{prefix}: price 为空")
        elif not is_number(price):
            errors.append(f"{prefix}: price '{price}' 不是数字（不要带“元”字）")
        elif float(price) <= 0:
            errors.append(f"{prefix}: price 必须大于 0")

        # --- spicy ---
        spicy = get("spicy")
        if not spicy:
            errors.append(f"{prefix}: spicy 为空")
        elif not is_number(spicy):
            errors.append(f"{prefix}: spicy '{spicy}' 不是数字")
        elif not (0 <= float(spicy) <= 3):
            errors.append(f"{prefix}: spicy '{spicy}' 超出范围，只能是 0/1/2/3")

        # --- meat ---
        meat = get("meat")
        if meat not in MEAT_VALUES:
            errors.append(f"{prefix}: meat '{meat}' 非法，只允许 荤/素/荤素")

        # --- staple ---
        staple = get("staple")
        if staple not in STAPLE_VALUES:
            errors.append(f"{prefix}: staple '{staple}' 非法，只允许 饭/面/粉/粥/无")

        # --- tags ---
        tags = split_multi(get("tags"))
        if not tags:
            errors.append(f"{prefix}: tags 为空（推荐算法靠标签匹配，不能空）")
        bad_tags = [t for t in tags if t not in TAG_VOCAB]
        if bad_tags:
            errors.append(
                f"{prefix}: tags 含词表外标签 {bad_tags}。"
                f"请改用词表内的标签，其余说明写进 note 列"
            )

        # --- allergens ---
        allergens = split_multi(get("allergens"))
        if not allergens:
            errors.append(f"{prefix}: allergens 为空（确实不含请填 '无'）")
        unknown_allergens = [a for a in allergens if a not in COMMON_ALLERGENS]
        if unknown_allergens:
            warnings.append(
                f"{prefix}: allergens 含非常见值 {unknown_allergens}，"
                f"确认拼写无误（常见值: {'/'.join(sorted(COMMON_ALLERGENS))}）"
            )

        # --- calories ---
        cal = get("calories")
        if not cal:
            errors.append(f"{prefix}: calories 为空")
        elif not is_number(cal):
            errors.append(f"{prefix}: calories '{cal}' 不是数字")
        elif float(cal) < 0:
            errors.append(f"{prefix}: calories 不能为负")

        # --- available ---
        avail = get("available")
        if avail not in BOOL_VALUES:
            errors.append(f"{prefix}: available '{avail}' 非法，只允许 是/否")

        # --- weight (可选) ---
        weight = get("weight")
        if weight:
            if not is_number(weight):
                errors.append(f"{prefix}: weight '{weight}' 不是数字")
            elif not (0 < float(weight) <= 3):
                warnings.append(f"{prefix}: weight '{weight}' 超出常见范围 (0, 3]")

        # --- 内容小检查 ---
        name = get("name")
        if name and ("," in name or MULTI_SEP in name):
            errors.append(f"{prefix}: name 不能含逗号或竖线")

    if row_count == 0:
        errors.append("没有任何数据行")

    return errors, warnings, row_count


# ---------------------------------------------------------------- 词表辅助


def print_vocab() -> None:
    print("\n【tags 可用词表】")
    print("  " + "  ".join(sorted(TAG_VOCAB)))
    print(f"\n【meal】  {'/'.join(sorted(MEAL_VALUES))}")
    print(f"【meat】  {'/'.join(sorted(MEAT_VALUES))}")
    print(f"【staple】{'/'.join(sorted(STAPLE_VALUES))}")
    print(f"【available】 是/否")


# ---------------------------------------------------------------- 主入口


def main() -> int:
    parser = argparse.ArgumentParser(description="校验云开发菜单导入 CSV")
    parser.add_argument("csv", type=Path, help="CSV 文件路径")
    parser.add_argument("--vocab", action="store_true", help="同时打印所有允许词表")
    args = parser.parse_args()

    if not args.csv.exists():
        eprint(f"[错误] 找不到文件: {args.csv}")
        return 1

    errors, warnings, count = validate(args.csv)

    print(f"检查文件: {args.csv}")
    print(f"数据行数: {count}")

    if warnings:
        print(f"\n提示 ({len(warnings)} 条)：")
        for w in warnings:
            print(f"  · {w}")

    if errors:
        print(f"\n[失败] 发现 {len(errors)} 个错误：")
        for e in errors:
            print(f"  ✗ {e}")
        print_vocab()
        print("\n修正后重新运行本脚本，全过再导入云端。")
        return 1

    print("\n[通过] 数据结构合法，可以导入云开发了。")
    if args.vocab:
        print_vocab()
    return 0


if __name__ == "__main__":
    sys.exit(main())
