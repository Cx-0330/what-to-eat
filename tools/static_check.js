#!/usr/bin/env node
/**
 * 小程序静态检查 —— 不依赖微信开发者工具，在 Node 里把能查的错都查掉。
 *
 * 查什么（每项都对应一类真实踩过的坑）：
 *   1. JSON 语法        —— 一个多余逗号就能让整个页面白屏
 *   2. JS 语法          —— 包进 Function 里只解析不执行，不触发 wx
 *   3. 页面四件套       —— app.json 注册了但文件缺一个，编译期报错很难懂
 *   4. WXML 标签白名单  —— 写了 <card> 这种不存在的标签，不会报错但也不渲染
 *   5. WXSS 变量        —— 用了未定义的 var(--x)，样式静默失效
 *   6. bindtap handler  —— 绑定了 JS 里不存在的方法，点了没反应且无提示
 *   7. WXML 中的属性    —— wx:for 缺 wx:key 会导致列表错乱
 *
 * 用法: node tools/static_check.js
 * 退出码: 0 全通过 / 1 有问题
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MP = path.join(ROOT, 'miniprogram');

let errs = [];
let warns = [];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** 只去注释，不动字符串内容 —— 用来避免把注释里的代码当真实代码 */
function stripWxssComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripWxmlComments(src) {
  return src.replace(/<!--[\s\S]*?-->/g, '');
}

/** 去 JS 注释（粗粒度，够用于「handler 是否存在」的判定） */
function stripJsComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const files = walk(MP);
const rel = (f) => path.relative(ROOT, f);

// ─────────────────────────── 1. JSON
const jsons = files.filter((f) => f.endsWith('.json'));
for (const f of jsons) {
  try {
    JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    errs.push(`JSON 非法 ${rel(f)}: ${e.message}`);
  }
}

// ─────────────────────────── 2. JS 语法
const jss = files.filter((f) => f.endsWith('.js'));
for (const f of jss) {
  const src = fs.readFileSync(f, 'utf8');
  try {
    // new Function 只做语法解析，不执行函数体，因此不会碰到 wx / getApp
    new Function('wx', 'getApp', 'Page', 'App', 'Component', 'module', 'exports', 'require', src);
  } catch (e) {
    errs.push(`JS 语法错误 ${rel(f)}: ${e.message}`);
  }
}

// ─────────────────────────── 3. 页面四件套
const appJson = JSON.parse(fs.readFileSync(path.join(MP, 'app.json'), 'utf8'));
for (const p of appJson.pages) {
  for (const ext of ['.js', '.wxml', '.json', '.wxss']) {
    if (!fs.existsSync(path.join(MP, p + ext))) {
      errs.push(`页面四件套缺失: ${p}${ext}`);
    }
  }
}

// ─────────────────────────── 4. WXML 标签白名单
// 微信内置组件 + 常用容器。<template>/<import> 等都是内置写法。
const WX_TAGS = new Set([
  'view', 'text', 'image', 'button', 'scroll-view', 'swiper', 'swiper-item',
  'block', 'template', 'import', 'include', 'wxs', 'navigator', 'input', 'textarea',
  'picker', 'checkbox', 'checkbox-group', 'radio', 'radio-group', 'switch', 'slider',
  'form', 'label', 'icon', 'progress', 'rich-text', 'video', 'canvas', 'map',
  'cover-view', 'cover-image', 'movable-area', 'movable-view', 'open-data',
  'web-view', 'ad', 'official-account', 'page-meta', 'navigation-bar',
  'root-portal', 'slot', 'editor', 'picker-view', 'picker-view-column',
  'audio', 'camera', 'live-player', 'live-pusher', 'functional-page-navigator',
  'keyboard-accessory', 'match-media', 'page-container', 'share-element',
  'page-wrapper', 'pull-to-refresh', 'grid-view', 'list-view', 'sticky-header',
  'sticky-section', 'span',
]);

const wxmls = files.filter((f) => f.endsWith('.wxml'));
for (const f of wxmls) {
  const src = stripWxmlComments(fs.readFileSync(f, 'utf8'));
  const re = /<([a-zA-Z][\w-]*)/g;
  const bad = new Set();
  let m;
  while ((m = re.exec(src))) {
    if (!WX_TAGS.has(m[1])) bad.add(m[1]);
  }
  if (bad.size) errs.push(`WXML 未知标签 ${rel(f)}: ${[...bad].join(', ')}`);
}

// ─────────────────────────── 5. WXSS 变量
const appWxss = stripWxssComments(fs.readFileSync(path.join(MP, 'app.wxss'), 'utf8'));
const defined = new Set();
const defRe = /(--[\w-]+)\s*:/g;
let dm;
while ((dm = defRe.exec(appWxss))) defined.add(dm[1]);

const wxsss = files.filter((f) => f.endsWith('.wxss'));
const undef = new Map();
for (const f of wxsss) {
  const src = stripWxssComments(fs.readFileSync(f, 'utf8'));
  const useRe = /var\((--[\w-]+)/g;
  let um;
  while ((um = useRe.exec(src))) {
    if (!defined.has(um[1])) {
      if (!undef.has(um[1])) undef.set(um[1], []);
      undef.get(um[1]).push(rel(f));
    }
  }
}
for (const [v, list] of undef) {
  errs.push(`WXSS 未定义变量 ${v}（用于 ${[...new Set(list)].join(', ')}）`);
}

// ─────────────────────────── 6. handler 是否真实存在
const EVENT_ATTRS = [
  'bindtap', 'catchtap', 'bindinput', 'bindchange', 'bindconfirm', 'bindblur',
  'bindfocus', 'bindlongpress', 'bindsubmit', 'bindscroll', 'catchtap',
];

for (const f of wxmls) {
  const src = stripWxmlComments(fs.readFileSync(f, 'utf8'));
  const jsPath = f.replace(/\.wxml$/, '.js');
  if (!fs.existsSync(jsPath)) continue;

  const jsSrc = stripJsComments(fs.readFileSync(jsPath, 'utf8'));
  const missing = new Set();

  for (const attr of EVENT_ATTRS) {
    // 只匹配静态值，跳过 {{}} 动态绑定（那种写法本身就该避免）
    const re = new RegExp(`${attr}="([^"{]+)"`, 'g');
    let m;
    while ((m = re.exec(src))) {
      const h = m[1].trim();
      if (!h) continue;
      // 方法定义形如  name(...)  {   或  name: function
      const patterns = [
        new RegExp(`^\\s+(async\\s+)?${h}\\s*\\(`, 'm'),
        new RegExp(`^\\s+${h}\\s*:\\s*(async\\s+)?function`, 'm'),
      ];
      if (!patterns.some((p) => p.test(jsSrc))) missing.add(h);
    }
  }
  if (missing.size) {
    errs.push(`handler 不存在于 ${rel(jsPath)}（被 ${rel(f)} 绑定）: ${[...missing].join(', ')}`);
  }
}

// ─────────────────────────── 7. wx:for 缺 wx:key
for (const f of wxmls) {
  const src = stripWxmlComments(fs.readFileSync(f, 'utf8'));
  // 找每个带 wx:for 的标签，在其属性范围内检查是否有 wx:key
  const tagRe = /<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\/?>/g;
  let m;
  while ((m = tagRe.exec(src))) {
    const attrs = m[2] || '';
    if (/wx:for=/.test(attrs) && !/wx:key=/.test(attrs)) {
      warns.push(`${rel(f)} 有 wx:for 缺 wx:key（列表可能错乱）: <${m[1]}>`);
    }
  }
}

// ─────────────────────────── 汇总
console.log('='.repeat(52));
console.log(`文件 ${files.length} · JSON ${jsons.length} · JS ${jss.length}`
  + ` · WXML ${wxmls.length} · WXSS ${wxsss.length}`);
console.log(`页面注册 ${appJson.pages.length} · WXSS 变量 ${defined.size}`);
console.log('='.repeat(52));

if (warns.length) {
  console.log(`\n提示 (${warns.length} 条)：`);
  warns.forEach((w) => console.log('  · ' + w));
}

if (errs.length) {
  console.log(`\n[失败] ${errs.length} 个问题：`);
  errs.forEach((e) => console.log('  ✗ ' + e));
  process.exit(1);
}

console.log('\n[通过] 静态检查全部通过');
process.exit(0);
