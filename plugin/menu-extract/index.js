/**
 * `@local/menu-extract` Host 半边。
 *
 * **这个插件不重新实现任何识别能力。** 识别管线是 what-to-eat/tools/ 下已有的
 * 真实脚本（extract_menu.py + menu_extract/ 五个模块），校验是已有的
 * tools/check_menu.py。Host 半边只做胶水：
 *
 *   1. 把管线命令暴露成受控动作，子进程输出直接进日志文件
 *      （不捕获管道 stdio —— Windows 受限沙箱禁止命名管道）；
 *   2. 读 review.json / menu_draft.csv 成一份给面板的 payload；
 *   3. 同源提供证据帧 PNG，面板里能直接看「这道菜在第几帧、哪一行」；
 *   4. 接收上传的 MP4 —— 浏览器不能往任意路径写文件，所以必须有一个
 *      same-origin 的 POST 把它落进工作区 inbox/。
 *
 * 所有路由都在 `/menu-extract/api/` 下。读接口对页面开放；
 * 变更类动作要求 same-origin POST。
 */

import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url))
const ROUTE = '/menu-extract/api'
const JOB_DIR = join(tmpdir(), 'menu-extract-jobs')
const INBOX = 'inbox'

/** 默认值；全部可由 bundle 行的 config 覆盖。 */
const DEFAULT_CONFIG = {
  workspace: 'D:\\toor\\work on dsh\\what-to-eat',
  python: 'py',
  ffmpegDir: 'D:\\toor\\tools\\ffmpeg\\bin',
  sampleFps: '2',
}

/** 面板可触发的动作；每个展开成固定命令。 */
const ACTIONS = {
  extract: { label: '提取菜单', kind: 'extract' },
  check: { label: '校验 CSV', kind: 'check' },
  selftest: { label: '跑回归测试', kind: 'selftest' },
}

const MIME = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml'],
])

export const name = 'menu-extract'
export const inject = ['webServer']

export function apply(ctx, rawConfig) {
  const config = { ...DEFAULT_CONFIG, ...pickDefined(rawConfig) }
  const jobs = new Map()

  ctx.inject(['webServer'], (hostCtx) => {
    const webServer = hostCtx.get('webServer')
    if (webServer === undefined) {
      console.warn('[menu-extract] webServer unavailable; menu panel API not mounted')
      return
    }
    const offs = [
      webServer.register({ kind: 'exact', path: `${ROUTE}/state`, handler: (req, res) => stateRoute(req, res, config, jobs) }),
      webServer.register({ kind: 'exact', path: `${ROUTE}/videos`, handler: (req, res) => videosRoute(req, res, config) }),
      webServer.register({ kind: 'exact', path: `${ROUTE}/upload`, handler: (req, res) => uploadRoute(req, res, config) }),
      webServer.register({ kind: 'exact', path: `${ROUTE}/run`, handler: (req, res) => runRoute(req, res, config, jobs) }),
      webServer.register({ kind: 'exact', path: `${ROUTE}/job`, handler: (req, res) => jobRoute(req, res, jobs) }),
      webServer.register({ kind: 'exact', path: `${ROUTE}/frame`, handler: (req, res) => frameRoute(req, res, config) }),
      webServer.register({ kind: 'exact', path: `${ROUTE}/csv`, handler: (req, res) => csvRoute(req, res, config) }),
    ]
    ctx.effect(() => () => { for (const off of offs) off() }, 'menu-extract: routes')
    console.log('[menu-extract] API mounted at ' + ROUTE)
  })
}

/* ------------------------------- helpers -------------------------------- */

function pickDefined(input) {
  const out = {}
  if (input !== null && typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) {
      if (typeof value === 'string' && value.trim().length > 0) out[key] = value.trim()
    }
  }
  return out
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function queryOf(req) {
  return new URL(req.url ?? '/', 'http://localhost').searchParams
}

function loopbackAuthority(host) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(host ?? ''))
}

function sameOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const host = req.headers.host
  if (host !== undefined && !loopbackAuthority(host)) return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

async function readJsonBody(req, limit = 1 << 20) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf-8'))
}

/** 路径必须落在工作区内，防目录穿越。 */
function insideWorkspace(config, rel) {
  const root = resolve(config.workspace)
  const target = resolve(root, rel)
  const ratio = relative(root, target)
  if (ratio.startsWith('..') || (isAbsolute(ratio) && !ratio.startsWith(root))) {
    throw new Error('path escapes workspace')
  }
  return target
}

async function tailLog(path, bytes = 4000) {
  try {
    const buf = await readFile(path, 'utf-8')
    return buf.length > bytes ? buf.slice(-bytes) : buf
  } catch {
    return ''
  }
}

/* -------------------------------- routes --------------------------------- */

async function stateRoute(req, res, config, jobs) {
  const outDir = insideWorkspace(config, 'out/menu')
  const csvPath = join(outDir, 'menu_draft.csv')
  const reviewPath = join(outDir, 'review.json')
  let review = null
  let csvText = null
  try { review = JSON.parse(await readFile(reviewPath, 'utf-8')) } catch { review = null }
  try { csvText = await readFile(csvPath, 'utf-8') } catch { csvText = null }

  const running = [...jobs.values()].find((j) => j.status === 'running')
  sendJson(res, 200, {
    ok: true,
    workspace: config.workspace,
    sampleFps: config.sampleFps,
    review,
    csvHeader: csvText === null ? null : csvText.split('\n')[0],
    csvRows: csvText === null ? 0 : Math.max(0, csvText.trim().split('\n').length - 1),
    job: running ? shapeJob(running) : null,
    actions: Object.entries(ACTIONS).map(([id, a]) => ({ id, label: a.label })),
  })
}

async function videosRoute(req, res, config) {
  const dir = insideWorkspace(config, INBOX)
  let names = []
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    names = entries
      .filter((e) => e.isFile() && /\.(mp4|mov|mkv|webm|avi)$/i.test(e.name))
      .filter((e) => !e.name.startsWith('_'))
      .map((e) => e.name)
  } catch { names = [] }
  sendJson(res, 200, { ok: true, videos: names })
}

/**
 * 上传 MP4。
 * 浏览器只能把文件放在系统选择器给出的路径，无法直接写工作区，
 * 所以这里接收原始字节流（`content-type` 不限，文件名走 query 参数），
 * 先写临时文件再原子 rename，避免半截文件被管线读到。
 */
async function uploadRoute(req, res, config) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'POST required' })
    return
  }
  if (!sameOrigin(req)) {
    sendJson(res, 403, { ok: false, error: 'untrusted origin' })
    return
  }
  const rawName = queryOf(req).get('name') ?? 'upload.mp4'
  const safe = basename(rawName).replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_')
  if (!/\.(mp4|mov|mkv|webm|avi)$/i.test(safe)) {
    sendJson(res, 400, { ok: false, error: '只接受 mp4/mov/mkv/webm/avi' })
    return
  }
  const dir = insideWorkspace(config, INBOX)
  await mkdir(dir, { recursive: true })
  const dest = join(dir, safe)
  const tmp = join(dir, `.${safe}.part`)

  const out = createWriteStream(tmp)
  let size = 0
  const maxBytes = 800 * 1024 * 1024
  try {
    for await (const chunk of req) {
      size += chunk.length
      if (size > maxBytes) {
        out.destroy()
        await unlink(tmp).catch(() => {})
        sendJson(res, 413, { ok: false, error: '文件超过 800MB' })
        return
      }
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r))
    }
    await new Promise((r, j) => out.end((err) => (err ? j(err) : r())))
    await rename(tmp, dest)
    sendJson(res, 200, { ok: true, name: safe, bytes: size })
  } catch (error) {
    out.destroy()
    await unlink(tmp).catch(() => {})
    sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
  }
}

async function runRoute(req, res, config, jobs) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'POST required' })
    return
  }
  if (!sameOrigin(req)) {
    sendJson(res, 403, { ok: false, error: 'untrusted origin' })
    return
  }
  let body
  try { body = await readJsonBody(req) } catch (error) {
    sendJson(res, 400, { ok: false, error: String(error?.message ?? error) })
    return
  }
  const actionId = String(body.action ?? '')
  const action = ACTIONS[actionId]
  if (action === undefined) {
    sendJson(res, 400, { ok: false, error: `unknown action: ${actionId}` })
    return
  }

  const running = [...jobs.values()].find((j) => j.status === 'running')
  if (running !== undefined) {
    sendJson(res, 409, { ok: false, error: `已有任务在跑：${running.label}`, job: shapeJob(running) })
    return
  }

  let video = String(body.video ?? '').trim()
  if (action.kind === 'extract') {
    if (video.length === 0) {
      sendJson(res, 400, { ok: false, error: '请先选择一个视频' })
      return
    }
    if (basename(video) !== video) {
      sendJson(res, 400, { ok: false, error: '视频名不合法' })
      return
    }
    const target = insideWorkspace(config, join(INBOX, video))
    try { await stat(target) } catch {
      sendJson(res, 404, { ok: false, error: `找不到视频：${video}` })
      return
    }
  }

  const job = startJob(config, actionId, action, video)
  jobs.set(job.id, job)
  if (jobs.size > 24) {
    for (const [key, value] of jobs) {
      if (jobs.size <= 12) break
      if (value.status !== 'running') jobs.delete(key)
    }
  }
  sendJson(res, 200, { ok: true, job: shapeJob(job) })
}

async function jobRoute(req, res, jobs) {
  const id = queryOf(req).get('id')
  const job = jobs.get(id)
  if (job === undefined) {
    sendJson(res, 404, { ok: false, error: 'job not found' })
    return
  }
  sendJson(res, 200, { ok: true, job: shapeJob(job), log: await tailLog(job.logPath) })
}

/**
 * 证据帧。
 * 只允许 `frames/` 下抽帧产物与 `out/menu/frames/` 的 keep_*.png，
 * 不接受任意路径 —— 这个接口是给面板显示证据用的，不是文件浏览器。
 */
async function frameRoute(req, res, config) {
  const name = queryOf(req).get('name') ?? ''
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
    sendJson(res, 400, { ok: false, error: 'bad frame name' })
    return
  }
  const ext = extname(name).toLowerCase()
  const type = MIME.get(ext)
  if (type === undefined) {
    sendJson(res, 415, { ok: false, error: 'unsupported frame type' })
    return
  }
  const candidates = [
    join('out', 'menu', 'frames', name),
    join('out', 'menu', '_work', 'frames', name),
  ]
  for (const rel of candidates) {
    try {
      const abs = insideWorkspace(config, rel)
      const body = await readFile(abs)
      res.writeHead(200, {
        'content-type': type,
        'cache-control': 'public, max-age=3600',
        'content-length': body.length,
      })
      res.end(body)
      return
    } catch { /* try next */ }
  }
  sendJson(res, 404, { ok: false, error: 'frame not found' })
}

async function csvRoute(req, res, config) {
  try {
    const body = await readFile(insideWorkspace(config, 'out/menu/menu_draft.csv'))
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="menu_draft.csv"',
      'content-length': body.length,
    })
    res.end(body)
  } catch {
    sendJson(res, 404, { ok: false, error: '还没有生成 CSV' })
  }
}

/* --------------------------------- jobs ---------------------------------- */

function startJob(config, actionId, action, video) {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const job = {
    id,
    action: actionId,
    label: action.label,
    video,
    status: 'running',
    startedAt: new Date().toISOString(),
    steps: [],
    logPath: join(JOB_DIR, `${id}.log`),
  }
  void executeJob(job, expand(config, action, video))
  return job
}

function expand(config, action, video) {
  const ws = config.workspace
  const script = (rel) => join(ws, ...rel.split('/'))
  const py = (rel, extra = []) => [config.python, script(rel), ...extra]

  if (action.kind === 'extract') {
    return [{
      id: 'extract',
      name: `提取 ${video}`,
      argv: py('tools/extract_menu.py', [
        join(ws, INBOX, video), '-o', join(ws, 'out', 'menu'),
        '--sample-fps', config.sampleFps,
      ]),
    }]
  }
  if (action.kind === 'check') {
    return [{
      id: 'check',
      name: '校验 CSV',
      argv: py('tools/check_menu.py', [join(ws, 'out', 'menu', 'menu_draft.csv')]),
    }]
  }
  return [{
    id: 'selftest',
    name: '回归测试',
    argv: py('tools/test_extract_menu.py'),
  }]
}

async function executeJob(job, steps) {
  try {
    await mkdir(JOB_DIR, { recursive: true })
    const log = createWriteStream(job.logPath, { flags: 'a' })
    for (const step of steps) {
      job.steps.push({ id: step.id, name: step.name, status: 'running' })
      log.write(`\n$ ${step.argv.map(quote).join(' ')}\n`)
      const code = await runStep(step.argv, job, log)
      const rec = job.steps[job.steps.length - 1]
      rec.exitCode = code
      rec.status = code === 0 ? 'done' : 'failed'
      if (code !== 0) {
        job.status = 'failed'
        job.exitCode = code
        job.endedAt = new Date().toISOString()
        log.end()
        return
      }
    }
    job.status = 'done'
    job.exitCode = 0
    job.endedAt = new Date().toISOString()
    log.end()
  } catch (error) {
    job.status = 'failed'
    job.error = String(error?.message ?? error)
    job.endedAt = new Date().toISOString()
  }
}

function quote(arg) {
  return /[\s"]/.test(String(arg)) ? `"${String(arg).replace(/"/g, '\\"')}"` : String(arg)
}

/**
 * 子进程输出直接写进日志文件，不走管道。
 * 受限的 Windows 沙箱里子进程拿不到命名管道，`stdio: 'pipe'` 会直接 EPERM。
 */
function runStep(argv, job, log) {
  return new Promise((resolveStep) => {
    let child
    try {
      child = spawn(argv[0], argv.slice(1), {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      })
    } catch (error) {
      log.write(`[spawn failed] ${error?.message}\n`)
      resolveStep(1)
      return
    }
    child.stdout.on('data', (chunk) => log.write(chunk))
    child.stderr.on('data', (chunk) => log.write(chunk))
    child.on('error', (error) => {
      log.write(`[spawn error] ${error?.message}\n`)
      resolveStep(1)
    })
    child.on('close', (code) => resolveStep(code ?? 1))
  })
}

function shapeJob(job) {
  return {
    id: job.id,
    action: job.action,
    label: job.label,
    video: job.video,
    status: job.status,
    startedAt: job.startedAt,
    endedAt: job.endedAt ?? null,
    exitCode: job.exitCode ?? null,
    error: job.error ?? null,
    steps: job.steps,
  }
}

/** 保留给未来：让面板能标记导出过的 CSV 版本。 */
export const __internal = { PACKAGE_DIR, ROUTE, INBOX, MIME, sep }
