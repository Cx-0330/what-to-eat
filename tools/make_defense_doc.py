# -*- coding: utf-8 -*-
"""
《今天吃森么》课程设计答辩文档 —— 按软件工程规范重写

写作依据（真实代码，不臆造）：
  · 架构：微信原生小程序 + 云开发（无自建服务器），三层 = 表现层/逻辑层/数据层
  · 数据模型：3 个集合 dishes / tastes / records（真实字段见 docs/02）
  · 核心算法：recommend.js —— 硬过滤 + 加权打分 + 逐层放松（真实权重 W 常量）
  · 交互：首页 → 分步筛选（7 组，逐步推进）→ 推荐结果（1 主推 + 2 备选 + 折叠）
  · 质量保障：check_menu.py 数据校验 + static_check.js 静态检查 + 两套离线测试
                （推荐引擎 98 条 + 页面流程 131 条，纯 Node 跑，不依赖开发者工具）

软件工程规范覆盖：
  IEEE 830 / GB/T 8567 文档结构，含 需求规格、设计（概要+详细）、实现、
  测试（分层策略+用例）、部署运维、度量与可维护性、风险与局限。
"""
from __future__ import annotations

import os

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
SHOT_DIR = os.path.join(OUT_DIR, "defense")
OUT = os.path.join(OUT_DIR, "今天吃森么l-课程设计答辩文档.docx")

# ── 配色（与小程序 408 主题呼应，正文保持黑白可打印）──
ACCENT = RGBColor(0x4B, 0x6B, 0x3F)      # 苔藓绿（深，打印可见）
INK = RGBColor(0x1C, 0x1E, 0x21)
GREY = RGBColor(0x66, 0x6B, 0x70)

BODY_FONT = "宋体"
HEAD_FONT = "黑体"
MONO = "Consolas"


# ═══════════════════════════════════ 基础排版工具
def set_cn_font(run, name=BODY_FONT, size=None, bold=None, color=None):
    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:eastAsia"), name)
    if size:
        run.font.size = Pt(size)
    if bold is not None:
        run.font.bold = bold
    if color is not None:
        run.font.color.rgb = color


def para(doc, text="", size=12, bold=False, align=None, space_before=0, space_after=6,
         first_line=False, color=None, font=BODY_FONT, line=1.5):
    """普通段落。text 为空时不创建段落（用 space_after 撑间距，避免空段落被 Word 判为结构问题）。
    需要纯间距时请改用 spacer()。"""
    if not text:
        return None
    p = doc.add_paragraph()
    if align is not None:
        p.alignment = align
    pf = p.paragraph_format
    pf.space_before = Pt(space_before)
    pf.space_after = Pt(space_after)
    pf.line_spacing = line
    if first_line:
        pf.first_line_indent = Pt(size * 2)      # 中文首行缩进 2 字
    if text:
        # 支持行内 **粗体**：docx 不认 Markdown，原样输出会显示星号，故拆成多个 run。
        # 只在显式要求 bold=True 时才整段加粗；行内标记独立生效。
        parts = text.split("**")
        for i, seg in enumerate(parts):
            if not seg:
                continue
            inline_bold = True if i % 2 == 1 else (True if bold else None)
            set_cn_font(p.add_run(seg), font, size, inline_bold, color)
    return p


def _apply_heading_style(p, level):
    """套用内置 Heading 样式 —— 这是 Word 导航窗格、自动目录、大纲视图的识别依据。
    视觉格式仍由 run 级字体/字号控制，样式只提供语义层级（outlineLvl）。
    注意：python-docx 默认模板的 Heading 样式未必带 w:outlineLvl，
    所以这里额外给样式补一条 outlineLvl，确保大纲级别被 Word 正确识别。"""
    p.style = f"Heading {level}"
    # 确保该 Heading 样式自带 outlineLvl（0-based：H1 → 0）
    st = p.style
    pPr = st.element.get_or_add_pPr()
    if pPr.find(qn("w:outlineLvl")) is None:
        lvl = OxmlElement("w:outlineLvl")
        lvl.set(qn("w:val"), str(level - 1))
        pPr.append(lvl)
    p.paragraph_format.keep_with_next = True


def h1(doc, text):
    p = doc.add_paragraph()
    _apply_heading_style(p, 1)          # 内部已设 keep_with_next（keepNext 会插到正确位置）
    pf = p.paragraph_format
    pf.space_before = Pt(18)
    pf.space_after = Pt(10)
    pf.left_indent = Pt(8)
    set_cn_font(p.add_run(text), HEAD_FONT, 16, True, ACCENT)
    # 左侧竖条（模拟 408 的 .blk h2）。
    # ⚠️ pBdr 在 OOXML 的 pPr 子元素顺序里排在 pStyle 之后、spacing/ind/keepNext 之前。
    # 手写 append 到末尾会得到 "unexpected child element 'pBdr'" 的 schema 错误。
    # 这里显式插到 pStyle 之后，保证顺序合规。
    pPr = p._p.get_or_add_pPr()
    pBdr = OxmlElement("w:pBdr")
    left = OxmlElement("w:left")
    left.set(qn("w:val"), "single")
    left.set(qn("w:sz"), "18")
    left.set(qn("w:space"), "8")
    left.set(qn("w:color"), "4B6B3F")
    pBdr.append(left)
    # OOXML 规定 pPr 子元素有严格顺序：pStyle → keepNext → … → pBdr → shd → spacing …
    # 简单 append 或 addnext(pStyle) 都会得到 schema 错误。用 insert_element_before
    # 按「必须排在我后面的兄弟元素」列表定位，python-docx 会把节点插到正确位置。
    pPr.insert_element_before(
        pBdr,
        "w:shd", "w:tabs", "w:suppressAutoHyphens", "w:kinsoku", "w:wordWrap",
        "w:overflowPunct", "w:topLinePunct", "w:autoSpaceDE", "w:autoSpaceDN",
        "w:bidi", "w:adjustRightInd", "w:snapToGrid", "w:spacing", "w:ind",
        "w:contextualSpacing", "w:mirrorIndents", "w:suppressOverlap", "w:jc",
        "w:textDirection", "w:textAlignment", "w:textboxTightWrap",
        "w:outlineLvl", "w:divId", "w:cnfStyle", "w:rPr", "w:sectPr", "w:pPrChange",
    )
    return p


def h2(doc, text):
    p = doc.add_paragraph()
    _apply_heading_style(p, 2)
    pf = p.paragraph_format
    pf.space_before = Pt(12)
    pf.space_after = Pt(6)
    set_cn_font(p.add_run(text), HEAD_FONT, 13.5, True, INK)
    return p


def h3(doc, text):
    p = doc.add_paragraph()
    _apply_heading_style(p, 3)
    pf = p.paragraph_format
    pf.space_before = Pt(8)
    pf.space_after = Pt(4)
    set_cn_font(p.add_run(text), HEAD_FONT, 12, True, INK)
    return p


def bullet(doc, text, size=12, level=0):
    """列表项。支持行内 **粗体** 标记 —— docx 不认 Markdown，原样输出会显示星号，
    所以这里解析 **...** 拆成多个 run，粗体段单独设 bold。"""
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_after = Pt(3)
    pf.line_spacing = 1.5
    pf.left_indent = Pt(18 + level * 18)
    pf.first_line_indent = Pt(-9)

    set_cn_font(p.add_run("· "), BODY_FONT, size)
    parts = text.split("**")
    for i, seg in enumerate(parts):
        if not seg:
            continue
        # 奇数下标是被 ** 包裹的内容 → 粗体
        set_cn_font(p.add_run(seg), BODY_FONT, size, True if i % 2 == 1 else None)
    return p


def code_block(doc, lines):
    """等宽代码/表格块：浅灰底 + 细边框"""
    tbl = doc.add_table(rows=1, cols=1)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    cell = tbl.cell(0, 0)
    shade(cell, "F4F5F3")
    cell.paragraphs[0].text = ""
    first = True
    for ln in lines:
        p = cell.paragraphs[0] if first else cell.add_paragraph()
        first = False
        pf = p.paragraph_format
        pf.space_before = Pt(0)
        pf.space_after = Pt(0)
        pf.line_spacing = 1.15
        set_cn_font(p.add_run(ln), MONO, 9.5, False, INK)
    return tbl


def shade(cell, hex_fill):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:fill"), hex_fill)
    tcPr.append(shd)


def table(doc, header, rows, widths=None, caption=None, size=10.5, caption_no=None):
    if caption:
        cap = doc.add_paragraph()
        cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
        cap.paragraph_format.space_before = Pt(8)
        cap.paragraph_format.space_after = Pt(3)
        cap.paragraph_format.keep_with_next = True
        label = f"表 {caption_no}　" if caption_no else ""
        set_cn_font(cap.add_run(label + caption), BODY_FONT, 10, True, INK)

    tbl = doc.add_table(rows=1, cols=len(header))
    tbl.style = "Table Grid"
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    hdr = tbl.rows[0]
    for i, h in enumerate(header):
        c = hdr.cells[i]
        shade(c, "E8EFE2")
        c.paragraphs[0].text = ""
        p = c.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(2)
        set_cn_font(p.add_run(h), HEAD_FONT, size, True, INK)

    for row in rows:
        r = tbl.add_row()
        for i, val in enumerate(row):
            c = r.cells[i]
            c.paragraphs[0].text = ""
            p = c.paragraphs[0]
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.line_spacing = 1.2
            set_cn_font(p.add_run(str(val)), BODY_FONT, size)

    if widths:
        # 关键：先关掉自动调整并把布局设为 fixed，再逐单元格设宽。
        # 否则 Word 会按内容重新分配列宽 —— 窄列（如「方向」）会被压到 1 字宽，
        # 中文就竖着排成“端 → 云”，非常难看。
        tbl.autofit = False
        tblPr = tbl._tbl.tblPr
        # tblLayout 在 tblPr 里排在 tblW 之后、tblCellMar 之前 —— 直接 append 会违反
        # schema 的固定顺序（"unexpected child element 'tblLayout'"）。
        if tblPr.find(qn("w:tblLayout")) is None:
            layout = OxmlElement("w:tblLayout")
            layout.set(qn("w:type"), "fixed")
            tblPr.insert_element_before(
                layout,
                "w:tblCellMar", "w:tblLook", "w:tblCaption", "w:tblDescription",
                "w:tblPrChange",
            )
        # 同时给表格指定总宽，避免 Word 用默认宽度覆盖
        total = sum(widths)
        tblW = tblPr.find(qn("w:tblW"))
        if tblW is None:
            tblW = OxmlElement("w:tblW")
            tblPr.insert_element_before(
                tblW,
                "w:jc", "w:tblCellSpacing", "w:tblInd", "w:tblBorders", "w:shd",
                "w:tblLayout", "w:tblCellMar", "w:tblLook", "w:tblCaption",
                "w:tblDescription", "w:tblPrChange",
            )
        tblW.set(qn("w:type"), "dxa")
        tblW.set(qn("w:w"), str(int(total * 567)))   # 1cm ≈ 567 twips
        # gridCol 也必须同步，否则 fixed 布局仍按旧栅格分配
        grid = tbl._tbl.find(qn("w:tblGrid"))
        if grid is not None:
            for i, gc in enumerate(grid.findall(qn("w:gridCol"))):
                if i < len(widths):
                    gc.set(qn("w:w"), str(int(widths[i] * 567)))
        for row in tbl.rows:
            for i, w in enumerate(widths):
                if i < len(row.cells):
                    row.cells[i].width = Cm(w)
    return tbl


def figure(doc, path, width_cm, caption, caption_no=None):
    if not os.path.exists(path):
        para(doc, f"[缺图] {os.path.basename(path)}", 10, color=GREY)
        return
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(8)
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.keep_with_next = True
    p.add_run().add_picture(path, width=Cm(width_cm))

    cap = doc.add_paragraph()
    cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    cap.paragraph_format.space_after = Pt(10)
    label = f"图 {caption_no}　" if caption_no else ""
    set_cn_font(cap.add_run(label + caption), BODY_FONT, 10, True, INK)


def figure_row(doc, paths, width_cm, caption, caption_no=None):
    """并排两张图（用无边框表格排版）"""
    tbl = doc.add_table(rows=1, cols=len(paths))
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, path in enumerate(paths):
        c = tbl.cell(0, i)
        c.paragraphs[0].text = ""
        p = c.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_after = Pt(2)
        if os.path.exists(path):
            p.add_run().add_picture(path, width=Cm(width_cm))
        else:
            set_cn_font(p.add_run("[缺图]"), BODY_FONT, 9, color=GREY)
    cap = doc.add_paragraph()
    cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    cap.paragraph_format.space_after = Pt(10)
    label = f"图 {caption_no}　" if caption_no else ""
    set_cn_font(cap.add_run(label + caption), BODY_FONT, 10, True, INK)
    return tbl


def add_page_number_footer(section):
    footer = section.footer
    p = footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    set_cn_font(p.add_run("— "), BODY_FONT, 9, color=GREY)
    # PAGE 域
    r = p.add_run()
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = " PAGE "
    fld_sep = OxmlElement("w:fldChar")
    fld_sep.set(qn("w:fldCharType"), "separate")
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    r._r.append(fld_begin)
    r2 = p.add_run()
    r2._r.append(instr)
    r3 = p.add_run()
    r3._r.append(fld_sep)
    r4 = p.add_run("1")
    set_cn_font(r4, BODY_FONT, 9, color=GREY)
    r5 = p.add_run()
    r5._r.append(fld_end)
    set_cn_font(p.add_run(" —"), BODY_FONT, 9, color=GREY)


# ═══════════════════════════════════ 文档开始
def main():
    doc = Document()

    # 页面设置 A4
    sec = doc.sections[0]
    sec.page_width = Cm(21.0)
    sec.page_height = Cm(29.7)
    sec.left_margin = Cm(3.0)
    sec.right_margin = Cm(3.0)
    sec.top_margin = Cm(2.5)
    sec.bottom_margin = Cm(2.5)

    # 正文默认样式
    normal = doc.styles["Normal"]
    normal.font.name = BODY_FONT
    normal.font.size = Pt(12)
    normal.element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)

    add_page_number_footer(sec)

    # 正文按软件工程导论 7 个生命周期阶段组织（见 _defense_body.py）
    import _defense_body
    _defense_body.build(doc)

    doc.save(OUT)
    print(f"[OK] {OUT}")
    print(f"     段落数 {len(doc.paragraphs)} · 表格数 {len(doc.tables)}")


if __name__ == "__main__":
    main()
