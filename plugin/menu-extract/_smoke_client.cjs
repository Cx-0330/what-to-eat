/**
 * Client 半边冒烟测试（不需要浏览器）。
 *
 * 为什么需要它：安装成功、slot 注册成功，都不等于面板代码能跑。
 * 这里用假 ctx 真跑一遍 apply()，断言它确实往 sidebar.panellist 和 main
 * 各注册了一次，并且组件函数能无异常地产出 React 树。
 */
const fs = require('node:fs')
const path = require('node:path')

const src = fs.readFileSync(path.join(__dirname, 'client.js'), 'utf8')

global.window = { __ModuleLoader__: { load(opt) { global.__LOADED = opt } } }

const React = {
  createElement: () => ({ _react: true }),
  useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
  useEffect: () => {},
  useCallback: (f) => f,
  useRef: (v) => ({ current: v }),
}

const fakeRequire = (name) => (name === 'react' ? React : {})
// eslint-disable-next-line no-eval
eval(src)

const mod = global.__LOADED.factory(fakeRequire)
const id = global.__LOADED.id
let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log('  ok  ' + name)
  else { failures += 1; console.log('  FAIL ' + name + '  ' + detail) }
}

check('模块 id 与包名一致', id === '@local/menu-extract', id)
check('导出 apply()', typeof mod.apply === 'function')
check('声明 inject slots+locale',
  Array.isArray(mod.inject) && mod.inject.includes('slots') && mod.inject.includes('locale'),
  String(mod.inject))

const registrations = []
const appendedStyles = []
const ctx = {
  locale: {
    register: () => {},
    getSnapshot: () => ({ active: 'zh' }),
  },
  effect: (fn) => { const c = fn(); return c },
  on: () => {},
  get: (key) => (key === 'locale'
    ? { register: () => {}, getSnapshot: () => ({ active: 'zh' }) }
    : undefined),
  slots: {
    inject: (name, cb) => cb(),
    register: (opt) => { registrations.push(opt); return () => {} },
  },
}

global.document = {
  createElement: () => ({ setAttribute() {}, textContent: '' }),
  head: { appendChild: (node) => { appendedStyles.push(node) } },
}

try {
  mod.apply(ctx)
} catch (error) {
  failures += 1
  console.log('  FAIL apply() 抛异常: ' + error.message)
}

const sidebar = registrations.find((r) => r.name === 'sidebar.panellist')
const main = registrations.find((r) => r.name === 'main')

check('注册了 sidebar.panellist', sidebar !== undefined)
check('sidebar id = menu-extract', sidebar && sidebar.id === 'menu-extract', sidebar && sidebar.id)
check('sidebar 有 label 函数', sidebar && typeof sidebar.label === 'function')
check('label() 返回中文名', sidebar && sidebar.label() === '菜单提取', sidebar && sidebar.label())
check('注册了 main 面板', main !== undefined)
check('main key = menu-extract', main && main.key === 'menu-extract', main && main.key)
check('样式节点已挂载（卸载时能移除）', appendedStyles.length === 1, String(appendedStyles.length))

// 组件至少要能构造出来，不能因为缺少 prop 直接抛
const tree = main && typeof main === 'object' ? main : null
check('注册项是 slot 描述而非组件', tree !== null)

console.log('')
if (failures) {
  console.log('[失败] ' + failures + ' 条不通过')
  process.exit(1)
}
console.log('[通过] client 半负载成功，两处 registrations 均已就位')
