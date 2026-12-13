#!/usr/bin/env node
/**
 * 从 data/菜单模板.csv 生成 miniprogram/utils/demo-dishes.js
 *
 * 为什么要有这一步：推荐页在云开发还没配好时也要能跑通，否则你没法验收算法。
 * 但手抄 40 条数据必然和 CSV 走偏（改个价格忘了同步），所以用脚本机械转换：
 *   CSV → demo-dishes.js
 * 改完 CSV 重跑本脚本即可，保证两边字段和类型永远一致。
 *
 * 用法: node tools/gen_demo_dishes.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CSV = path.join(ROOT, 'data/菜单模板.csv');
const OUT = path.join(ROOT, 'miniprogram/utils/demo-dishes.js');

// ─────────────────────────────────────────────── 最小 CSV 解析（支持引号包裹）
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

const NUMBER_FIELDS = ['price', 'spicy', 'calories', 'weight'];

function main() {
  const raw = fs.readFileSync(CSV, 'utf8').replace(/^\uFEFF/, '');
  const rows = parseCsv(raw);
  const head = rows[0].map((s) => s.trim());

  const dishes = rows.slice(1)
    .filter((r) => r.length && r.join('').trim())
    .map((r) => {
      const o = {};
      head.forEach((h, i) => {
        let v = (r[i] || '').trim();
        if (NUMBER_FIELDS.includes(h)) {
          const n = Number(v);
          v = Number.isFinite(n) ? n : (h === 'weight' ? 1.0 : 0);
        }
        o[h] = v;
      });
      return {
        id: o.id,
        name: o.name,
        stall: o.stall,
        location: o.location,
        meal: o.meal,
        price: o.price,
        spicy: o.spicy,
        meat: o.meat,
        staple: o.staple,
        tags: o.tags,
        allergens: o.allergens,
        calories: o.calories,
        available: o.available,
        weight: o.weight || 1.0,
        note: o.note || '',
      };
    });

  if (!dishes.length) {
    console.error('[失败] CSV 里没有数据行');
    process.exit(1);
  }

  // 校验必填字段，防止把半张表写进兜底数据
  const REQUIRED = ['id', 'name', 'stall', 'location', 'meal', 'spicy', 'staple', 'tags', 'allergens', 'available'];
  const problems = [];
  dishes.forEach((d, i) => {
    for (const f of REQUIRED) {
      if (d[f] === '' || d[f] == null) problems.push(`第 ${i + 2} 行 ${d.name || '?'} 的 ${f} 为空`);
    }
    if (d.id && !/^d\d{3,}$/.test(d.id)) problems.push(`第 ${i + 2} 行 id '${d.id}' 格式不对`);
  });
  if (problems.length) {
    console.error('[失败] CSV 有问题，先跑 tools/check_menu.py：');
    problems.slice(0, 10).forEach((p) => console.error('  · ' + p));
    process.exit(1);
  }

  // 生成 JS 字面量：键按字段顺序，字符串统一单引号
  const lit = (v) => (typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "\\'")}'`);
  const lines = dishes.map((d) => {
    const fields = Object.entries(d)
      .map(([k, v]) => `    ${k}: ${lit(v)}`)
      .join(',\n');
    return `  {\n${fields},\n  }`;
  });

  const text = `/**
 * 内置兜底菜品 —— 由 data/菜单模板.csv 机械转换生成，请勿手改
 *
 * 生成命令：node tools/gen_demo_dishes.js   （改完 CSV 重跑）
 * 用途：云开发环境还没配好、或 dishes 集合还没导入时，推荐页仍能出结果，
 *       这样你随时能验收推荐逻辑，不必等云端就绪。
 * 字段与 CSV 严格同构 —— tags / meal / allergens 都是 'a|b' 字符串而非数组，
 * 因为云开发 CSV 导入后就是字符串，两边必须一致，否则推荐永远匹配不到。
 */

module.exports = [
${lines.join(',\n')},
];
`;

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, text, 'utf8');
  console.log(`[完成] ${dishes.length} 道菜 → ${path.relative(ROOT, OUT)}`);
}

main();
