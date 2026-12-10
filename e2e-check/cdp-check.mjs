// 独立 CDP 校验脚本：390x844 Chromium，510 条分析记录下的布局与交互口径
import { spawn } from 'node:child_process'

const WIDTH = 390
const HEIGHT = 844
const BASE = 'http://127.0.0.1:4173'

const browser = spawn('chromium', [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  `--remote-debugging-port=9222`,
  `--window-size=${WIDTH},${HEIGHT}`,
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] })

browser.stderr.on('data', () => {})

async function waitForEndpoint() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch('http://127.0.0.1:9222/json/version')
      if (res.ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('DevTools endpoint not ready')
}

await waitForEndpoint()
const list = await (await fetch('http://127.0.0.1:9222/json/list')).json()
const page = list.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => ws.addEventListener('open', resolve))

let msgId = 0
const pending = new Map()
ws.addEventListener('message', (event) => {
  const data = JSON.parse(event.data)
  if (data.id && pending.has(data.id)) {
    const { resolve, reject } = pending.get(data.id)
    pending.delete(data.id)
    if (data.error) reject(new Error(JSON.stringify(data.error)))
    else resolve(data.result)
  }
})
function send(method, params = {}) {
  const id = ++msgId
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails.exception?.description ?? result.exceptionDetails))
  return result.result.value
}

await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false })

// ---- 1. 播种 510 条分析记录 ----
await send('Page.navigate', { url: BASE })
await new Promise((r) => setTimeout(r, 1500))
await evaluate(`localStorage.removeItem('lab-analysis-desk:entries')`)
await evaluate(`localStorage.removeItem('lab-analysis-desk:cross-cases')`)
await send('Page.navigate', { url: `${BASE}/analysis` })
await new Promise((r) => setTimeout(r, 1200))
await evaluate(`
  (() => {
    const raw = localStorage.getItem('lab-analysis-desk:entries')
    const data = JSON.parse(raw)
    data.analysis = Array.from({ length: 510 }, (_, i) => ({
      id: i + 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      '样品编号': 'S-' + String(i + 1).padStart(4, '0'),
      '检测值': String(10 + (i % 40)),
      '方法编号': 'ANAL-' + String(i + 1).padStart(4, '0'),
      '登记编号': 'AN-' + String(i + 1).padStart(4, '0'),
      '负责人': '分析员',
      '生效版本': 'v1',
      '附注': ''
    }))
    localStorage.setItem('lab-analysis-desk:entries', JSON.stringify(data))
  })()
`)
await send('Page.navigate', { url: `${BASE}/analysis` })
await new Promise((r) => setTimeout(r, 1500))

const report = {}
report.rowCount = await evaluate(`document.querySelectorAll('[data-testid^="row-"]').length`)
report.scrollHeight510 = await evaluate(`document.documentElement.scrollHeight`)

// ---- 2. 悬浮入口位置（不打开抽屉时，FAB 距文档顶部）----
const fabRect = await evaluate(`(() => { const r = document.querySelector('[data-testid="cross-fab"]').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, inViewport: r.top >= 0 && r.bottom <= window.innerHeight } })()`)
report.fab = fabRect

// ---- 3. 打开抽屉，执行全部检查按钮距文档顶部 ----
await evaluate(`document.querySelector('[data-testid="cross-fab"]').click()`)
await new Promise((r) => setTimeout(r, 300))
report.drawerVisible = await evaluate(`!!document.querySelector('[data-testid="cross-drawer"]')`)
const runAllRect = await evaluate(`(() => { const r = document.querySelector('[data-testid="cross-run-all"]').getBoundingClientRect(); return { topFromDocumentTop: r.top + window.scrollY, topInViewport: r.top } })()`)
report.runAll = runAllRect

// ---- 4. 抽屉内部滚动，文档本身不被拉长 ----
report.scrollHeightWithDrawer = await evaluate(`document.documentElement.scrollHeight`)
report.windowInnerHeight = await evaluate(`window.innerHeight`)

// ---- 5. 执行全部检查并标记（用空白+温湿度数据制造命中）----
await evaluate(`
  (() => {
    const raw = localStorage.getItem('lab-analysis-desk:entries')
    const data = JSON.parse(raw)
    data.blank = [{ id: 901, status: '已确认', pending: false, abnormal: false, '空白编号': 'B-1', '检测指标': 'ANAL', '空白值': '0.09', '登记编号': 'B-1', '负责人': 'x', '生效版本': 'v1', '附注': '' }]
    data.room = [{ id: 902, status: '已确认', pending: false, abnormal: false, '房间编号': 'R-1', '温度读数': '35', '湿度读数': '55', '登记编号': 'R-1', '负责人': 'x', '生效版本': 'v1', '附注': '' }]
    localStorage.setItem('lab-analysis-desk:entries', JSON.stringify(data))
  })()
`)
await send('Page.navigate', { url: `${BASE}/analysis` })
await new Promise((r) => setTimeout(r, 1500))
await evaluate(`document.querySelector('[data-testid="cross-fab"]').click()`)
await new Promise((r) => setTimeout(r, 300))
await evaluate(`document.querySelector('[data-testid="cross-run-all"]').click()`)
await new Promise((r) => setTimeout(r, 400))
report.failedCheckCount = await evaluate(`document.querySelector('[data-testid="cross-run-all"]') && document.querySelectorAll('.cross-check-item.check-fail').length`)
await evaluate(`document.querySelector('[data-testid="cross-apply-mark"]').click()`)
await new Promise((r) => setTimeout(r, 500))
report.submitNotice = await evaluate(`document.querySelector('[data-testid="cross-submit-notice"]')?.textContent ?? ''`)

// ---- 6. 切到复核办理：同一笔受理，按理由展示 ----
await evaluate(`document.querySelector('[data-testid="cross-tab-review"]').click()`)
await new Promise((r) => setTimeout(r, 300))
report.caseCount = await evaluate(`document.querySelectorAll('[data-testid^="case-"]').length`)
report.reasonCountFirstCase = await evaluate(`document.querySelector('.review-case')?.querySelectorAll('.review-reason').length ?? 0`)
report.reasonLabels = await evaluate(`Array.from(document.querySelectorAll('.review-case .reason-label')).slice(0,4).map(e => e.textContent)`)
report.pendingBadge = await evaluate(`document.querySelector('[data-testid="cross-pending-badge"]')?.textContent ?? ''`)

// ---- 7. 复核：先办结空白一项 ----
const blankReasonId = await evaluate(`
  (() => {
    const el = Array.from(document.querySelectorAll('.review-reason')).find(e => e.querySelector('.reason-label').textContent.includes('空白超限'))
    return el ? el.getAttribute('data-testid').replace('reason-', '') : null
  })()
`)
await evaluate(`
  (() => {
    const scope = document.querySelector('[data-testid="reason-reviewer-${blankReasonId}"]')
    scope.value = '复核员张三'; scope.dispatchEvent(new Event('input', { bubbles: true }))
    const ta = document.querySelector('[data-testid="reason-conclusion-${blankReasonId}"]')
    ta.value = '空白复测合格'; ta.dispatchEvent(new Event('input', { bubbles: true }))
  })()
`)
await new Promise((r) => setTimeout(r, 200))
await evaluate(`Array.from(document.querySelectorAll('[data-testid="reason-close"]'))[0].click()`)
await new Promise((r) => setTimeout(r, 300))
report.afterBlankClose = await evaluate(`
  (() => {
    const statuses = Array.from(document.querySelectorAll('.review-case .reason-status')).map(e => e.textContent)
    const caseStatus = document.querySelector('[data-testid^="case-status-"]').textContent
    return { statuses, caseStatus }
  })()
`)

// ---- 8. 分析行上的「办理复核」入口 ----
report.rowEntryExists = await evaluate(`!!document.querySelector('[data-testid^="case-entry-"]')`)

// ---- 9. 结果复核模块页共用同一受理 ----
await send('Page.navigate', { url: `${BASE}/review` })
await new Promise((r) => setTimeout(r, 1200))
await evaluate(`document.querySelector('[data-testid="cross-fab"]').click()`)
await new Promise((r) => setTimeout(r, 300))
await evaluate(`document.querySelector('[data-testid="cross-tab-review"]').click()`)
await new Promise((r) => setTimeout(r, 300))
report.reviewPageSeesCases = await evaluate(`document.querySelectorAll('.review-case').length`)
report.reviewPageHistoryVisible = await evaluate(`!!document.querySelector('.reason-history')`)

console.log(JSON.stringify(report, null, 2))
ws.close()
browser.kill()
process.exit(0)
