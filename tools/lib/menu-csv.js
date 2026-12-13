#!/usr/bin/env node
/**
 * 菜单 CSV 读取 —— 测试与工具共用的唯一解析口径
 *
 * 为什么要抽出来：test_recommend.js 和 test_page_flow.js 都要读菜单，
 * 各写一份解析器迟早分叉（比如一边把 price 转成数字、一边保留字符串，
 * 断言就会因为"以为同构其实不同"假通过）。所以集中在这里。
 *
 * 支持 Excel「另存为 CSV UTF-8」产出的双引号包裹字段（字段里有逗号时）。
 * 值一律保留字符串、只去首尾空格 —— 与云开发 CSV 导入后拿到的形态一致，
 * 这样测试跑的就是线上真实的取值类型（数字字段由引擎自己 Number()）。
 */

const fs = require('fs');

/** 解析 CSV 文本 → 二维数组 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let inQuote = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuote) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; }
        else inQuote = false;
      } else cur += ch;
      continue;
    }
    if (ch === '"') { inQuote = true; continue; }
    if (ch === ',') { row.push(cur); cur = ''; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; continue; }
    cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

/** 读菜单文件 → 记录数组（键名取首行，跳过空行） */
function loadMenu(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const rows = parseCsv(raw);
  const head = rows[0].map((s) => s.trim());
  return rows.slice(1)
    .filter((r) => r.length && r.join('').trim())
    .map((r) => {
      const o = {};
      head.forEach((h, i) => { o[h] = (r[i] || '').trim(); });
      return o;
    });
}

module.exports = { parseCsv, loadMenu };