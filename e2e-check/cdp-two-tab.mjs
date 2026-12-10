// 双标签页 + 重复提交/失效场景校验
import { spawn } from 'node:child_process'

const BASE = 'http://127.0.0.1:4173'
const browser = spawn('chromium', [
  '--headless=new', '--no-sandbox', '--disable-gpu',
  '--remote-debugging-port=9223', '--window-size=390,844', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] })
browser.stderr.on('data', () => {})

for (let i = 0; i < 50; i++) {
  try {
    const res = await fetch('http://127.0.0.1:9223/json/version')
    if (res.ok) break
  } catch {}
  await new Promise((r) => setTimeout(r, 200))
}

async function newTab(url) {
  const res = await fetch(`http://127.0.0.1:9223/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
  return res.json()
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let msgId = 0
  const pending = new Map()
  const ready = new Promise((resolve) => ws.addEventListener('open', resolve))
  ws.addEventListener('message', (event) => {
    const data = JSON.parse(event.data)
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id)
      pending.delete(data.id)
      data.error ? reject(new Error(JSON.stringify(data.error))) : resolve(data.result)
    }
  })
  async function send(method, params = {}) {
    await ready
    const id = ++msgId
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async function evalJs(expression) {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'eval error')
    return result.result.value
  }
  return { send, evalJs, close: () => ws.close() }
}

const tabAInfo = await newTab('about:blank')
const tabBInfo = await newTab('about:blank')
const tabA = connect(tabAInfo.webSocketDebuggerUrl)
const tabB = connect(tabBInfo.webSocketDebuggerUrl)
await tabA.send('Page.enable')
await tabB.send('Page.enable')

// 准备最小数据：1 条分析 + 空白超限 + 温湿度异常
const seed = `
  localStorage.removeItem('lab-analysis-desk:cross-cases');
  const data = JSON.parse(localStorage.getItem('lab-analysis-desk:entries'));
  data.analysis = [{ id: 10, status: '已确认', pending: false, abnormal: false, '样品编号': 'S-100', '检测值': '12', '方法编号': 'COD-M', '登记编号': 'AN-10', '负责人': 'x', '生效版本': 'v1', '附注': '' }];
  data.blank = [{ id: 20, status: '已确认', pending: false, abnormal: false, '空白编号': 'B-1', '检测指标': 'COD', '空白值': '0.05', '登记编号': 'B-1', '负责人': 'x', '生效版本': 'v1', '附注': '' }];
  data.room = [{ id: 30, status: '已确认', pending: false, abnormal: false, '房间编号': 'R-1', '温度读数': '35', '湿度读数': '55', '登记编号': 'R-1', '负责人': 'x', '生效版本': 'v1', '附注': '' }];
  for (const k of ['sample','project','curve','qc','parallel','reagent','solution','instrument','waste','review']) data[k] = [];
  localStorage.setItem('lab-analysis-desk:entries', JSON.stringify(data));
`

await tabA.send('Page.navigate', { url: BASE })
await new Promise((r) => setTimeout(r, 800))
await tabA.evalJs(seed)
await tabA.send('Page.navigate', { url: `${BASE}/analysis` })
await tabB.send('Page.navigate', { url: `${BASE}/analysis` })
await new Promise((r) => setTimeout(r, 1200))

const report = {}

// 标签 A：执行全部检查并提交标记
await tabA.evalJs(`document.querySelector('[data-testid="cross-fab"]').click()`)
await new Promise((r) => setTimeout(r, 200))
await tabA.evalJs(`document.querySelector('[data-testid="cross-run-all"]').click()`)
await new Promise((r) => setTimeout(r, 300))
await tabA.evalJs(`document.querySelector('[data-testid="cross-apply-mark"]').click()`)
await new Promise((r) => setTimeout(r, 400))
report.afterFirstSubmit = await tabA.evalJs(`document.querySelector('[data-testid="cross-submit-notice"]').textContent`)

// 标签 B：不刷新页面，打开抽屉应通过 storage 事件看到同一笔受理
await tabB.evalJs(`document.querySelector('[data-testid="cross-fab"]').click()`)
await new Promise((r) => setTimeout(r, 200))
await tabB.evalJs(`document.querySelector('[data-testid="cross-tab-review"]').click()`)
await new Promise((r) => setTimeout(r, 300))
report.tabBSeesCaseWithoutReload = await tabB.evalJs(`document.querySelectorAll('.review-case').length`)
report.tabBReasonLabels = await tabB.evalJs(`Array.from(document.querySelectorAll('.review-case .reason-label')).map(e => e.textContent)`)

// 标签 B：再执行一次全部检查并提交 —— 同一原因应合并，不产生新受理
await tabB.evalJs(`document.querySelector('[data-testid="cross-tab-check"]').click()`)
await tabB.evalJs(`document.querySelector('[data-testid="cross-run-all"]').click()`)
await new Promise((r) => setTimeout(r, 300))
await tabB.evalJs(`document.querySelector('[data-testid="cross-apply-mark"]').click()`)
await new Promise((r) => setTimeout(r, 400))
report.afterSecondSubmit = await tabB.evalJs(`document.querySelector('[data-testid="cross-submit-notice"]').textContent`)
report.totalReasonsAfterDuplicate = await tabB.evalJs(`document.querySelectorAll('.review-reason').length`)

// 标签 B：另一人刷新环境记录（真实流程：改完数据重新进入页面）后再次提交
// —— 环境理由失效，空白理由仍待办
await tabB.evalJs(`
  (() => {
    const data = JSON.parse(localStorage.getItem('lab-analysis-desk:entries'));
    data.room = [{ id: 30, status: '已确认', pending: false, abnormal: false, '房间编号': 'R-1', '温度读数': '24', '湿度读数': '55', '登记编号': 'R-1', '负责人': 'x', '生效版本': 'v1', '附注': '' }];
    localStorage.setItem('lab-analysis-desk:entries', JSON.stringify(data));
  })()
`)
await tabB.send('Page.navigate', { url: `${BASE}/analysis` })
await new Promise((r) => setTimeout(r, 1200))
await tabB.evalJs(`document.querySelector('[data-testid="cross-fab"]').click()`)
await new Promise((r) => setTimeout(r, 200))
await tabB.evalJs(`document.querySelector('[data-testid="cross-run-all"]').click()`)
await new Promise((r) => setTimeout(r, 300))
await tabB.evalJs(`document.querySelector('[data-testid="cross-apply-mark"]').click()`)
await new Promise((r) => setTimeout(r, 400))
report.afterInvalidation = await tabB.evalJs(`
  (() => {
    const reasons = Array.from(document.querySelectorAll('.review-reason')).map(e => ({
      label: e.querySelector('.reason-label').textContent,
      status: e.querySelector('.reason-status').textContent,
      effective: e.getAttribute('data-effective')
    }))
    return {
      reasons,
      caseStatus: document.querySelector('[data-testid^="case-status-"]').textContent,
      badge: document.querySelector('[data-testid="cross-pending-badge"]')?.textContent ?? ''
    }
  })()
`)

// 标签 A 不刷新也应通过 storage 事件同步到失效状态
await tabA.evalJs(`document.querySelector('[data-testid="cross-tab-review"]').click()`)
await new Promise((r) => setTimeout(r, 300))
report.tabASyncedStatuses = await tabA.evalJs(`Array.from(document.querySelectorAll('.review-reason .reason-status')).map(e => e.textContent)`)

console.log(JSON.stringify(report, null, 2))
tabA.close()
tabB.close()
browser.kill()
process.exit(0)
