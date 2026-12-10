// 重开后续办 + 留存待签 + 合并办结的端到端校验
import { spawn } from 'node:child_process'

const BASE = 'http://127.0.0.1:4173'
const browser = spawn('chromium', [
  '--headless=new', '--no-sandbox', '--disable-gpu',
  '--remote-debugging-port=9224', '--window-size=390,844', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] })
browser.stderr.on('data', () => {})
for (let i = 0; i < 50; i++) {
  try { if ((await fetch('http://127.0.0.1:9224/json/version')).ok) break } catch {}
  await new Promise((r) => setTimeout(r, 200))
}
const target = (await (await fetch('http://127.0.0.1:9224/json/list')).json()).find((t) => t.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve) => ws.addEventListener('open', resolve))
let msgId = 0
const pending = new Map()
ws.addEventListener('message', (event) => {
  const data = JSON.parse(event.data)
  if (data.id && pending.has(data.id)) {
    const { resolve, reject } = pending.get(data.id)
    pending.delete(data.id)
    data.error ? reject(new Error(JSON.stringify(data.error))) : resolve(data.result)
  }
})
function send(method, params = {}) {
  const id = ++msgId
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
}
async function evalJs(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'eval error')
  return result.result.value
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
await send('Page.enable')
await send('Page.navigate', { url: BASE })
await sleep(800)
await evalJs(`
  localStorage.removeItem('lab-analysis-desk:cross-cases');
  const data = JSON.parse(localStorage.getItem('lab-analysis-desk:entries'));
  data.analysis = [{ id: 10, status: '已确认', pending: false, abnormal: false, '样品编号': 'S-100', '检测值': '12', '方法编号': 'COD-M', '登记编号': 'AN-10', '负责人': 'x', '生效版本': 'v1', '附注': '' }];
  data.blank = [{ id: 20, status: '已确认', pending: false, abnormal: false, '空白编号': 'B-1', '检测指标': 'COD', '空白值': '0.05', '登记编号': 'B-1', '负责人': 'x', '生效版本': 'v1', '附注': '' }];
  data.room = [{ id: 30, status: '已确认', pending: false, abnormal: false, '房间编号': 'R-1', '温度读数': '35', '湿度读数': '55', '登记编号': 'R-1', '负责人': 'x', '生效版本': 'v1', '附注': '' }];
  for (const k of ['sample','project','curve','qc','parallel','reagent','solution','instrument','waste','review']) data[k] = [];
  localStorage.setItem('lab-analysis-desk:entries', JSON.stringify(data));
`)
const report = {}

async function openReviewDrawer() {
  await evalJs(`document.querySelector('[data-testid="cross-fab"]').click()`)
  await sleep(200)
  await evalJs(`document.querySelector('[data-testid="cross-tab-review"]').click()`)
  await sleep(200)
}

// 提交标记
await send('Page.navigate', { url: `${BASE}/analysis` })
await sleep(1000)
await evalJs(`document.querySelector('[data-testid="cross-fab"]').click()`)
await sleep(200)
await evalJs(`document.querySelector('[data-testid="cross-run-all"]').click()`)
await sleep(300)
await evalJs(`document.querySelector('[data-testid="cross-apply-mark"]').click()`)
await sleep(400)

// 分析行的办理入口存在
report.analysisRowEntry = await evalJs(`!!document.querySelector('[data-testid="case-entry-10"]')`)

// 空白理由：留存待签（不办结）
await evalJs(`document.querySelector('[data-testid="cross-tab-review"]').click()`)
await sleep(200)
const blankId = await evalJs(`
  Array.from(document.querySelectorAll('.review-reason')).find(e => e.querySelector('.reason-label').textContent.includes('空白超限')).getAttribute('data-testid').replace('reason-','')
`)
await evalJs(`
  (() => {
    const reviewer = document.querySelector('[data-testid="reason-reviewer-${blankId}"]');
    reviewer.value = '复核员李四';
    reviewer.dispatchEvent(new Event('input', { bubbles: true }));
    const el = document.querySelector('[data-testid="reason-conclusion-${blankId}"]');
    el.value = '空白复测合格，留作待签';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-testid="reason-save"]').click();
  })()
`)
await sleep(300)
report.afterSavePending = await evalJs(`
  (() => ({
    blankStatus: document.querySelector('[data-testid="reason-status-${blankId}"]').textContent,
    caseStatus: document.querySelector('[data-testid^="case-status-"]').textContent,
    footCount: document.querySelector('[data-testid^="case-foot-"] button').textContent
  }))()
`)

// 重开页面：从结果复核模块进入同一笔受理
await send('Page.navigate', { url: `${BASE}/review` })
await sleep(1200)
await openReviewDrawer()
report.reopened = await evalJs(`
  (() => {
    const blankEl = Array.from(document.querySelectorAll('.review-reason')).find(e => e.querySelector('.reason-label').textContent.includes('空白超限'));
    return {
      cases: document.querySelectorAll('.review-case').length,
      blankStatus: blankEl.querySelector('.reason-status').textContent,
      blankReviewerHydrated: blankEl.querySelector('[data-testid^="reason-reviewer-"]').value,
      blankConclusionHydrated: blankEl.querySelector('[data-testid^="reason-conclusion-"]').value,
      pendingReasons: Array.from(document.querySelectorAll('.review-reason')).filter(e => ['待办','待签'].includes(e.querySelector('.reason-status').textContent)).length
    }
  })()
`)

// 合并办结：填写复核人 + 环境理由结论后点合并办结
const roomId = await evalJs(`
  Array.from(document.querySelectorAll('.review-reason')).find(e => e.querySelector('.reason-label').textContent.includes('环境异常')).getAttribute('data-testid').replace('reason-','')
`)
report.roomId = roomId
await evalJs(`
  (() => {
    const el = document.querySelector('[data-testid="reason-conclusion-${roomId}"]');
    el.value = '环境核查完成，异常已处置';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    const reviewer = document.querySelector('[data-testid^="case-reviewer-"]');
    reviewer.value = '复核员王五';
    reviewer.dispatchEvent(new Event('input', { bubbles: true }));
  })()
`)
await sleep(200)
report.beforeClick = await evalJs(`
  (() => ({
    roomDraft: document.querySelector('[data-testid="reason-conclusion-${roomId}"]').value,
    reviewerDraft: document.querySelector('[data-testid^="case-reviewer-"]').value
  }))()
`)
await evalJs(`document.querySelector('[data-testid="case-batch-close"]').click()`)
await sleep(400)
report.uiError = await evalJs(`document.querySelector('.error-text')?.textContent ?? ''`)
report.afterBatchClose = await evalJs(`
  (() => ({
    statuses: Array.from(document.querySelectorAll('.review-reason .reason-status')).map(e => e.textContent),
    caseStatus: document.querySelector('[data-testid^="case-status-"]').textContent,
    badge: document.querySelector('[data-testid="cross-pending-badge"]')?.textContent ?? '无待复核徽标',
    footGone: !document.querySelector('[data-testid^="case-foot-"]')
  }))()
`)

console.log(JSON.stringify(report, null, 2))
ws.close()
browser.kill()
process.exit(0)
