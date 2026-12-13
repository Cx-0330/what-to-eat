window.__ModuleLoader__.load({
  id: '@local/menu-extract',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const BASE = '/menu-extract/api'
    const PANEL_ID = 'menu-extract'
    const NS = 'menu-extract'

    // 408 工作台同款深色：深渊黑灰画布 / 卡面 / 霓虹黄绿 / 雾白正文 / 猩红告警。
    const INK = {
      neon: '#A2D332',
      charcoal: '#1C1E21',
      mist: '#E3E5E6',
      moss: '#4B6B3F',
      crimson: '#D82B22',
    }

    const T = {
      zh: {
        'entry.label': '菜单提取',
        'head.title': '菜单录屏 → 菜品库',
        'head.sub': '上传商家的电子菜单录屏，识别出菜品与价格，导出 dishes 16 字段草稿。',
        'step.upload': '① 选视频',
        'step.run': '② 识别',
        'step.review': '③ 复核',
        'step.export': '④ 导出',
        'btn.upload': '选择 MP4',
        'btn.run': '开始识别',
        'btn.check': '校验 CSV',
        'btn.selftest': '跑回归测试',
        'btn.export': '下载 CSV',
        'btn.refresh': '刷新',
        'label.video': '视频文件',
        'label.fps': '抽帧频率',
        'empty.video': 'inbox/ 里还没有视频',
        'empty.result': '还没有识别结果，先选一个视频跑一次。',
        'running': '识别中…',
        'stat.dishes': '菜品数',
        'stat.frames': '保留帧',
        'stat.rows': 'CSV 行数',
        'col.name': '菜名',
        'col.price': '价格',
        'col.stall': '档口',
        'col.fields': '推断字段',
        'col.evidence': '证据',
        'evidence.hint': '点一行看它在第几帧、第几行像素。',
        'inferred.hint': '⚠ 这些字段菜单上没有，是按菜名规则推断的，导入前请人工确认。',
        'check.pass': '校验通过，可以导入云开发',
        'check.fail': '校验失败，见日志',
        'footer.reuse': '识别由 RapidOCR + ffmpeg 完成；本面板只做编排与证据展示。',
        'upload.done': '已上传',
        'upload.fail': '上传失败',
        'err.video': '请先选择视频',
      },
      en: {
        'entry.label': 'Menu extract',
        'head.title': 'Menu recording → dish library',
        'head.sub': 'Upload a vendor menu screen recording, extract dishes and prices, export a 16-field dishes draft.',
        'step.upload': '① Pick video',
        'step.run': '② Extract',
        'step.review': '③ Review',
        'step.export': '④ Export',
        'btn.upload': 'Choose MP4',
        'btn.run': 'Extract',
        'btn.check': 'Validate CSV',
        'btn.selftest': 'Run regression',
        'btn.export': 'Download CSV',
        'btn.refresh': 'Refresh',
        'label.video': 'Video',
        'label.fps': 'Sample rate',
        'empty.video': 'No video in inbox/ yet',
        'empty.result': 'No result yet — pick a video and run once.',
        'running': 'Extracting…',
        'stat.dishes': 'Dishes',
        'stat.frames': 'Kept frames',
        'stat.rows': 'CSV rows',
        'col.name': 'Dish',
        'col.price': 'Price',
        'col.stall': 'Stall',
        'col.fields': 'Inferred',
        'col.evidence': 'Evidence',
        'evidence.hint': 'Click a row to see its frame and pixel box.',
        'inferred.hint': '⚠ These fields are not on the menu; inferred by rules. Confirm before import.',
        'check.pass': 'Valid — ready to import',
        'check.fail': 'Validation failed, see log',
        'footer.reuse': 'Recognition runs on RapidOCR + ffmpeg; this panel only orchestrates and shows evidence.',
        'upload.done': 'Uploaded',
        'upload.fail': 'Upload failed',
        'err.video': 'Pick a video first',
      },
    }

    let activeLocale = 'zh'
    function currentLocale() {
      try {
        return activeLocale
      } catch {
        return 'zh'
      }
    }
    function tr(key) {
      const dict = T[currentLocale()] ?? T.zh
      return dict[key] ?? T.zh[key] ?? key
    }

    const CSS = `
.me-root { position: relative; height: 100%; overflow: hidden; color: ${INK.mist};
  font-family: inherit; isolation: isolate; background: ${INK.charcoal};
  --me-neon: ${INK.neon}; --me-mist: ${INK.mist}; --me-moss: ${INK.moss};
  --me-crimson: ${INK.crimson};
  --me-line: rgba(227,229,230,0.12);
  --me-surface: rgba(34,37,41,0.72); }
.me-page { position: relative; height: 100%; overflow-y: auto; overscroll-behavior: contain;
  padding: 24px max(20px, 3vw) 42px; box-sizing: border-box;
  background:
    radial-gradient(70% 46% at 88% 0%, rgba(162,211,50,0.09), rgba(28,30,33,0) 62%),
    radial-gradient(60% 44% at 6% 100%, rgba(75,107,63,0.11), rgba(28,30,33,0) 60%),
    linear-gradient(180deg, ${INK.charcoal} 0%, #141619 100%); }
.me-page::-webkit-scrollbar { width: 9px; }
.me-page::-webkit-scrollbar-track { background: transparent; }
.me-page::-webkit-scrollbar-thumb { background: rgba(162,211,50,0.26); border-radius: 9px; }
.me-shell { max-width: 1120px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }

.me-head { padding: 18px 22px 16px; border-radius: 16px; border: 1px solid var(--me-line);
  background: linear-gradient(140deg, rgba(34,37,41,0.82), rgba(34,37,41,0.44));
  position: relative; }
.me-head::after { content: ''; position: absolute; left: 22px; right: 22px; bottom: 0; height: 1px;
  background: linear-gradient(90deg, rgba(162,211,50,0.85), rgba(162,211,50,0.10) 46%, transparent); }
.me-title { font-size: 19px; font-weight: 700; letter-spacing: 0.2px; margin: 0 0 6px;
  color: var(--me-mist); }
.me-sub { font-size: 12.5px; line-height: 1.6; color: rgba(227,229,230,0.62); margin: 0; }

.me-steps { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
.me-step { font-size: 11.5px; padding: 5px 10px; border-radius: 999px;
  border: 1px solid var(--me-line); color: rgba(227,229,230,0.55); }
.me-step[data-on="1"] { border-color: rgba(162,211,50,0.5); color: var(--me-neon);
  background: rgba(162,211,50,0.08); }

.me-card { border-radius: 16px; border: 1px solid var(--me-line);
  background: var(--me-surface); backdrop-filter: blur(8px); padding: 16px 18px; }
.me-card-title { font-size: 12px; letter-spacing: 0.6px; text-transform: uppercase;
  color: rgba(227,229,230,0.5); margin: 0 0 12px; font-weight: 600; }

.me-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.me-btn { appearance: none; border: 1px solid rgba(162,211,50,0.36); cursor: pointer;
  background: rgba(162,211,50,0.10); color: var(--me-neon);
  padding: 8px 14px; border-radius: 10px; font-size: 12.5px; font-weight: 600;
  font-family: inherit; transition: background 120ms ease, border-color 120ms ease; }
.me-btn:hover:not(:disabled) { background: rgba(162,211,50,0.18); border-color: rgba(162,211,50,0.6); }
.me-btn:disabled { opacity: 0.42; cursor: not-allowed; }
.me-btn[data-kind="ghost"] { border-color: var(--me-line); background: transparent;
  color: rgba(227,229,230,0.78); }
.me-btn[data-kind="ghost"]:hover:not(:disabled) { background: rgba(227,229,230,0.06); }

.me-select { appearance: none; background: #191b1f; color: var(--me-mist);
  border: 1px solid var(--me-line); border-radius: 10px; padding: 8px 12px;
  font-size: 12.5px; font-family: inherit; min-width: 200px; max-width: 100%; }
.me-select:focus { outline: 1px solid rgba(162,211,50,0.5); }

.me-field-label { font-size: 11.5px; color: rgba(227,229,230,0.5); margin-right: 6px; }

.me-stats { display: flex; gap: 10px; flex-wrap: wrap; }
.me-stat { flex: 1 1 120px; border-radius: 12px; border: 1px solid var(--me-line);
  background: rgba(20,22,25,0.5); padding: 12px 14px; }
.me-stat-num { font-size: 22px; font-weight: 700; color: var(--me-neon);
  font-variant-numeric: tabular-nums; }
.me-stat-label { font-size: 11px; color: rgba(227,229,230,0.52); margin-top: 2px; }

/* 表格 */
.me-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.me-table th { text-align: left; font-weight: 600; font-size: 11px; letter-spacing: 0.4px;
  color: rgba(227,229,230,0.5); padding: 7px 10px; border-bottom: 1px solid var(--me-line);
  position: sticky; top: 0; background: #1d2024; z-index: 1; }
.me-table td { padding: 8px 10px; border-bottom: 1px solid rgba(227,229,230,0.07);
  vertical-align: top; }
.me-table tr[data-sel="1"] td { background: rgba(162,211,50,0.09); }
.me-table tr:hover td { background: rgba(227,229,230,0.045); cursor: pointer; }
.me-name { color: var(--me-mist); font-weight: 600; }
.me-price { color: var(--me-neon); font-variant-numeric: tabular-nums; }
.me-warn { color: ${INK.crimson}; font-size: 11px; }
.me-muted { color: rgba(227,229,230,0.45); }
.me-scroll { max-height: 420px; overflow-y: auto; border-radius: 12px; }
.me-scroll::-webkit-scrollbar { width: 8px; }
.me-scroll::-webkit-scrollbar-thumb { background: rgba(162,211,50,0.24); border-radius: 8px; }

.me-evidence { display: flex; gap: 16px; flex-wrap: wrap; align-items: flex-start;
  margin-top: 12px; padding-top: 14px; border-top: 1px dashed var(--me-line); }
.me-frame-wrap { position: relative; border-radius: 12px; overflow: hidden;
  border: 1px solid var(--me-line); background: #101214; }
.me-frame-img { display: block; max-width: 100%; max-height: 460px; }
.me-box { position: absolute; border: 2px solid ${INK.neon};
  box-shadow: 0 0 0 1px rgba(0,0,0,0.6); border-radius: 3px; }
.me-box-price { border-color: ${INK.moss}; }
.me-ev-meta { font-size: 12px; line-height: 1.75; color: rgba(227,229,230,0.72); }
.me-ev-meta b { color: var(--me-mist); font-weight: 600; }

.me-log { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px;
  line-height: 1.6; white-space: pre-wrap; word-break: break-all;
  max-height: 260px; overflow-y: auto; padding: 12px 14px; border-radius: 12px;
  background: #101214; border: 1px solid var(--me-line);
  color: rgba(227,229,230,0.72); }
.me-note { font-size: 11.5px; line-height: 1.65; color: rgba(227,229,230,0.5); }
.me-badge { display: inline-block; font-size: 10.5px; padding: 2px 7px; border-radius: 999px;
  border: 1px solid rgba(216,43,34,0.42); color: #f08a84; background: rgba(216,43,34,0.1);
  margin-right: 4px; margin-bottom: 3px; }
.me-ok { color: var(--me-neon); }
`

    function Icon({ active, size = 18 }) {
      const tone = active ? INK.neon : 'rgba(227,229,230,0.78)'
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true,
        style: { display: 'block', overflow: 'visible' },
      },
        h('rect', { x: 2.5, y: 4.5, width: 14, height: 15, rx: 2.6, fill: 'none',
          stroke: tone, strokeWidth: 1.4 }),
        h('circle', { cx: 9.5, cy: 17, r: 1.5, fill: active ? INK.neon : INK.moss }),
        h('path', { d: 'M13 7.6h8.5M13 11.6h6M13 15.6h4', stroke: tone, strokeWidth: 1.5,
          strokeLinecap: 'round', opacity: 0.9 }),
      )
    }

    function Panel(props) {
      const [state, setState] = React.useState(null)
      const [videos, setVideos] = React.useState([])
      const [video, setVideo] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [log, setLog] = React.useState('')
      const [sel, setSel] = React.useState(null)
      const [notice, setNotice] = React.useState('')
      const pollRef = React.useRef(null)

      const load = React.useCallback(async () => {
        try {
          const [s, v] = await Promise.all([
            fetch(BASE + '/state').then((r) => r.json()),
            fetch(BASE + '/videos').then((r) => r.json()),
          ])
          if (s.ok) setState(s)
          if (v.ok) {
            setVideos(v.videos)
            setVideo((prev) => (prev && v.videos.includes(prev) ? prev : (v.videos[0] ?? '')))
          }
        } catch (error) {
          setNotice(String(error))
        }
      }, [])

      React.useEffect(() => {
        void load()
        return () => { if (pollRef.current) clearInterval(pollRef.current) }
      }, [load])

      const poll = React.useCallback((jobId) => {
        if (pollRef.current) clearInterval(pollRef.current)
        pollRef.current = setInterval(async () => {
          try {
            const r = await fetch(BASE + '/job?id=' + encodeURIComponent(jobId)).then((x) => x.json())
            if (!r.ok) return
            setLog(r.log ?? '')
            if (r.job.status !== 'running') {
              clearInterval(pollRef.current)
              pollRef.current = null
              setBusy(false)
              void load()
            }
          } catch { /* 面板轮询失败不该打断用户 */ }
        }, 700)
      }, [load])

      const post = React.useCallback(async (action, extra = {}) => {
        setBusy(true)
        setLog('')
        try {
          const r = await fetch(BASE + '/run', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action, ...extra }),
          }).then((x) => x.json())
          if (!r.ok) {
            setBusy(false)
            setNotice(r.error ?? '失败')
            return
          }
          setNotice('')
          poll(r.job.id)
        } catch (error) {
          setBusy(false)
          setNotice(String(error))
        }
      }, [poll])

      const upload = React.useCallback(async (file) => {
        setBusy(true)
        setNotice('')
        try {
          const r = await fetch(BASE + '/upload?name=' + encodeURIComponent(file.name), {
            method: 'POST',
            body: file,
          }).then((x) => x.json())
          if (!r.ok) {
            setNotice((tr('upload.fail') + ': ') + (r.error ?? ''))
          } else {
            setNotice(tr('upload.done') + ': ' + r.name)
            setVideo(r.name)
            await load()
          }
        } catch (error) {
          setNotice(String(error))
        } finally {
          setBusy(false)
        }
      }, [load])

      const review = state?.review
      const rows = review?.rows ?? []
      const steps = state?.job
      const activeStep = !state?.review ? 0 : (rows.length > 0 ? 2 : 1)

      return h('div', { className: 'me-root' },
        h('div', { className: 'me-page' },
          h('div', { className: 'me-shell' },

            // ---- 头部 ----
            h('div', { className: 'me-head' },
              h('h1', { className: 'me-title' }, tr('head.title')),
              h('p', { className: 'me-sub' }, tr('head.sub')),
              h('div', { className: 'me-steps' },
                ['step.upload', 'step.run', 'step.review', 'step.export'].map((k, i) =>
                  h('span', { key: k, className: 'me-step', 'data-on': i <= activeStep ? '1' : '0' },
                    tr(k)))),
            ),

            // ---- 上传 + 识别 ----
            h('div', { className: 'me-card' },
              h('p', { className: 'me-card-title' }, tr('step.upload') + ' · ' + tr('step.run')),
              h('div', { className: 'me-row' },
                h('label', { className: 'me-select', style: { cursor: 'pointer', textAlign: 'center' } },
                  tr('btn.upload'),
                  h('input', {
                    type: 'file', accept: '.mp4,.mov,.mkv,.webm,.avi',
                    style: { display: 'none' },
                    onChange: (e) => {
                      const f = e.target.files?.[0]
                      if (f) void upload(f)
                      e.target.value = ''
                    },
                  }),
                ),
                videos.length > 0
                  ? h('span', { className: 'me-field-label' }, tr('label.video') + '：')
                  : null,
                videos.length > 0
                  ? h('select', {
                      className: 'me-select',
                      value: video,
                      onChange: (e) => setVideo(e.target.value),
                    }, videos.map((v) => h('option', { key: v, value: v }, v)))
                  : h('span', { className: 'me-muted', style: { fontSize: 12 } }, tr('empty.video')),
                h('button', {
                  className: 'me-btn', disabled: busy || !video,
                  onClick: () => (video ? post('extract', { video }) : setNotice(tr('err.video'))),
                }, busy ? tr('running') : tr('btn.run')),
              ),
              h('div', { className: 'me-row', style: { marginTop: 12 } },
                h('button', {
                  className: 'me-btn', 'data-kind': 'ghost', disabled: busy || rows.length === 0,
                  onClick: () => post('check'),
                }, tr('btn.check')),
                h('button', {
                  className: 'me-btn', 'data-kind': 'ghost', disabled: busy,
                  onClick: () => post('selftest'),
                }, tr('btn.selftest')),
                h('button', {
                  className: 'me-btn', 'data-kind': 'ghost', disabled: busy,
                  onClick: () => void load(),
                }, tr('btn.refresh')),
                h('a', {
                  className: 'me-btn', 'data-kind': 'ghost', href: BASE + '/csv',
                  style: { textDecoration: 'none', opacity: rows.length ? 1 : 0.42,
                    pointerEvents: rows.length ? 'auto' : 'none' },
                }, tr('btn.export')),
              ),
              notice ? h('p', { className: 'me-note', style: { marginTop: 10, color: INK.neon } }, notice) : null,
            ),

            // ---- 统计 ----
            rows.length > 0
              ? h('div', { className: 'me-stats' },
                  h('div', { className: 'me-stat' },
                    h('div', { className: 'me-stat-num' }, String(rows.length)),
                    h('div', { className: 'me-stat-label' }, tr('stat.dishes'))),
                  h('div', { className: 'me-stat' },
                    h('div', { className: 'me-stat-num' }, String(review?.frame_stats?.kept ?? '—')),
                    h('div', { className: 'me-stat-label' }, tr('stat.frames'))),
                  h('div', { className: 'me-stat' },
                    h('div', { className: 'me-stat-num' }, String(state?.csvRows ?? 0)),
                    h('div', { className: 'me-stat-label' }, tr('stat.rows'))),
                )
              : null,

            // ---- 结果表 ----
            h('div', { className: 'me-card' },
              h('p', { className: 'me-card-title' }, tr('step.review')),
              rows.length === 0
                ? h('p', { className: 'me-note' }, tr('empty.result'))
                : h('div',
                    h('div', { className: 'me-scroll' },
                      h('table', { className: 'me-table' },
                        h('thead', null, h('tr', null,
                          h('th', null, '#'),
                          h('th', null, tr('col.name')),
                          h('th', null, tr('col.price')),
                          h('th', null, tr('col.stall')),
                          h('th', null, tr('col.fields'))),
                        ),
                        h('tbody', null, rows.map((row) =>
                          h('tr', {
                            key: row.id, 'data-sel': sel?.id === row.id ? '1' : '0',
                            onClick: () => setSel(row),
                          },
                            h('td', { className: 'me-muted' }, row.id),
                            h('td', { className: 'me-name' }, row.name),
                            h('td', { className: 'me-price' }, row.price ?? '—'),
                            h('td', { className: 'me-muted' }, row.stall ?? '—'),
                            h('td', null,
                              (row.inferred ?? []).length === 0
                                ? h('span', { className: 'me-ok' }, '✓')
                                : h('span', { className: 'me-warn' },
                                    (row.inferred ?? []).join(' ')),
                            ),
                          )),
                        ),
                      ),
                    ),
                    h('p', { className: 'me-note', style: { marginTop: 10 } }, tr('inferred.hint')),
                    h('p', { className: 'me-note' }, tr('evidence.hint')),
                  ),
            ),

            // ---- 证据帧 ----
            sel
              ? h('div', { className: 'me-card' },
                  h('p', { className: 'me-card-title' }, tr('col.evidence') + ' · ' + sel.name),
                  h('div', { className: 'me-evidence' },
                    h(FrameProof, { row: sel }),
                    h('div', { className: 'me-ev-meta' },
                      h('div', null, h('b', null, tr('col.price')), ' ', String(sel.price ?? '—')),
                      h('div', null, h('b', null, tr('col.evidence')),
                        ' 帧 ', String(sel.evidence?.best_frame ?? '—'),
                        ' · 置信度 ', String(sel.evidence?.ocr_score ?? '—')),
                      h('div', null, h('b', null, '出现次数'),
                        ' ', String(sel.evidence?.seen_in_frames ?? '—')),
                      (sel.evidence?.variants ?? []).length
                        ? h('div', null, h('b', null, '其它写法'),
                            ' ', sel.evidence.variants.join(' / '))
                        : null,
                    ),
                  ),
                )
              : null,

            // ---- 日志 ----
            log
              ? h('div', { className: 'me-card' },
                  h('p', { className: 'me-card-title' }, '日志'),
                  h('div', { className: 'me-log' }, log),
                )
              : null,

            h('p', { className: 'me-note' }, tr('footer.reuse')),
          ),
        ),
      )
    }

    /**
     * 证据帧：图片按原始像素尺寸展示，再用绝对定位把 OCR 框叠上去。
     * df 是图片显示宽度 / 原始宽度，框坐标必须同比例缩放。
     */
    function FrameProof({ row }) {
      const ev = row?.evidence
      const src = ev?.frame_path
        ? BASE + '/frame?name=' + encodeURIComponent(String(ev.frame_path).split(/[\\/]/).pop())
        : null
      const [df, setDf] = React.useState(0)
      if (!src || !ev?.name_box) return null
      const nb = ev.name_box
      const pb = ev.price_box
      return h('div', null,
        h('div', { className: 'me-frame-wrap' },
          h('img', {
            className: 'me-frame-img',
            src,
            onLoad: (e) => {
              const img = e.currentTarget
              if (img.naturalWidth > 0) setDf(img.clientWidth / img.naturalWidth)
            },
          }),
          df > 0
            ? h('div', {
                className: 'me-box',
                style: {
                  left: nb.x0 * df + 'px', top: nb.y0 * df + 'px',
                  width: (nb.x1 - nb.x0) * df + 'px',
                  height: (nb.y1 - nb.y0) * df + 'px',
                },
              })
            : null,
          df > 0 && pb
            ? h('div', {
                className: 'me-box me-box-price',
                style: {
                  left: pb.x0 * df + 'px', top: pb.y0 * df + 'px',
                  width: (pb.x1 - pb.x0) * df + 'px',
                  height: (pb.y1 - pb.y0) * df + 'px',
                },
              })
            : null,
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, T), 'menu-extract: dictionaries')

        const locale = ctx.get('locale')
        const syncLocale = () => {
          try {
            activeLocale = locale.getSnapshot().active
          } catch {
            activeLocale = 'zh'
          }
        }
        syncLocale()
        ctx.effect(() => ctx.on('locale/change', syncLocale), 'menu-extract: locale sync')

        const label = () => {
          const dict = T[currentLocale()] ?? T.zh
          return dict['entry.label'] ?? '菜单提取'
        }

        ctx.effect(() => {
          const node = document.createElement('style')
          node.setAttribute('data-menu-extract', '1')
          node.textContent = CSS
          document.head.appendChild(node)
          return () => node.remove()
        }, 'menu-extract: styles')

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 60,
          label,
          locale: NS,
        }, Icon))

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, (props) => Panel(props)))
      },
    }
  },
})
