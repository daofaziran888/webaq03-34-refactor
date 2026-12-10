<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
            <button
              v-if="meta.key === 'analysis' && caseByAnalysisId(Number(row.id))"
              class="link review-entry"
              type="button"
              :data-testid="`case-entry-${row.id}`"
              @click="openCaseForAnalysis(Number(row.id))"
            >
              办理复核
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>

    <!-- 固定悬浮入口：长台账下也始终在视口内，不再随 510 行表格沉到页面底部 -->
    <button
      class="cross-fab btn primary"
      data-testid="cross-fab"
      type="button"
      @click="openDrawer('check')"
    >
      跨模块数据流
      <span v-if="pendingReasonTotal > 0" class="cross-fab-badge" data-testid="cross-pending-badge">
        待复核 {{ pendingReasonTotal }}
      </span>
    </button>

    <!-- 跨模块数据流抽屉：检查面板与复核办理共用同一笔实际受理 -->
    <div v-if="drawerOpen" class="cross-drawer-backdrop" data-testid="cross-drawer" @click.self="closeDrawer">
      <section class="cross-drawer" role="dialog" aria-label="跨模块数据流">
        <header class="cross-drawer-head">
          <h3>跨模块数据流分析</h3>
          <button class="btn ghost" data-testid="cross-close" type="button" @click="closeDrawer">收起</button>
        </header>

        <nav class="cross-tabs">
          <button
            class="cross-tab"
            :class="{ active: drawerTab === 'check' }"
            data-testid="cross-tab-check"
            type="button"
            @click="drawerTab = 'check'"
          >
            检查与标记
          </button>
          <button
            class="cross-tab"
            :class="{ active: drawerTab === 'review' }"
            data-testid="cross-tab-review"
            type="button"
            @click="drawerTab = 'review'"
          >
            复核办理
            <span v-if="pendingReasonTotal > 0" class="cross-tab-badge">{{ pendingReasonTotal }}</span>
          </button>
        </nav>

        <!-- 检查与标记 -->
        <div v-show="drawerTab === 'check'" class="cross-tab-panel">
          <div class="cross-actions">
            <button class="btn primary" data-testid="cross-run-all" type="button" @click="runAllCrossChecks">
              执行全部检查
            </button>
            <button
              class="btn"
              data-testid="cross-apply-mark"
              type="button"
              :disabled="!crossResult || !crossResult.hasFailed"
              @click="applyCrossMark"
            >
              标记受影响记录
            </button>
            <button class="btn ghost" data-testid="cross-clear" type="button" @click="clearCrossResult">
              清除结果
            </button>
          </div>

          <div class="cross-check-list">
            <button
              v-for="action in crossActions"
              :key="action.label"
              class="link cross-check-btn"
              data-testid="cross-action-btn"
              type="button"
              @click="runSingleCrossCheck(action)"
            >
              {{ action.label }}
            </button>
          </div>

          <p v-if="lastSubmitNotice" class="cross-submit-notice" data-testid="cross-submit-notice">
            {{ lastSubmitNotice }}
          </p>

          <div v-if="crossResult" class="cross-result-area">
            <div class="cross-result-head">
              <span v-if="crossResult.hasFailed" class="cross-status-badge failed">
                异常：{{ crossResult.checks.filter((c) => !c.ok).length }} 项
              </span>
              <span v-else class="cross-status-badge ok">全部通过</span>
              <span v-if="lastMarkSummary.marked > 0" class="cross-mark-summary" data-testid="cross-mark-summary">
                本次标记 {{ lastMarkSummary.marked }} 条记录（同一记录多理由只标记一次）
              </span>
            </div>

            <div class="cross-module-grid">
              <article
                v-for="(info, modKey) in crossResult.moduleSummary"
                :key="modKey"
                class="cross-module-card"
                :class="{ 'has-fail': info.failed > 0 }"
              >
                <span class="cross-module-key">{{ modKey }}</span>
                <span class="cross-module-stat">{{ info.failed }}/{{ info.total }} 项异常</span>
              </article>
            </div>

            <div v-if="crossResult.checks.length" class="cross-check-detail-list">
              <article
                v-for="check in crossResult.checks"
                :key="check.id"
                class="cross-check-item"
                :class="{ 'check-fail': !check.ok, 'check-pass': check.ok }"
              >
                <header class="check-item-head">
                  <span class="check-type-badge" :class="check.type">{{ check.type }}</span>
                  <span class="check-trigger">{{ check.triggerModule }} → {{ check.targetModule }}</span>
                  <span class="check-status">{{ check.ok ? '通过' : '异常' }}</span>
                </header>
                <p class="check-summary">{{ check.summary }}</p>
                <p class="check-detail" v-if="!check.ok">{{ check.detail }}</p>
                <p class="check-meta" v-if="check.affectedRowIds.length">
                  影响 {{ check.affectedRowIds.length }} 条 {{ check.targetModule }} 记录
                </p>
              </article>
            </div>
          </div>
        </div>

        <!-- 复核办理：与检查面板读取同一笔受理 -->
        <div v-show="drawerTab === 'review'" class="cross-tab-panel">
          <div class="review-toolbar">
            <label class="review-filter">
              <span>按样品/分析编号检索</span>
              <input v-model="caseFilter" data-testid="case-filter" placeholder="输入样品编号或分析编号" />
            </label>
            <button class="btn ghost" data-testid="case-refresh" type="button" @click="refreshCrossCases">刷新受理</button>
          </div>

          <p class="review-empty" v-if="!visibleCases.length">暂无已受理的跨模块分析。</p>

          <article
            v-for="caseItem in visibleCases"
            :key="caseItem.caseId"
            class="review-case"
            :data-testid="`case-${caseItem.caseId}`"
            :data-status="caseStatusOf(caseItem)"
          >
            <header class="review-case-head">
              <div>
                <strong>分析记录 #{{ caseItem.analysisRowId }}</strong>
                <span class="review-case-meta">{{ caseItem.sampleNo || '未关联样品' }} · {{ caseItem.analysisNo || '—' }}</span>
              </div>
              <span
                class="cross-status-badge"
                :class="caseStatusOf(caseItem) === '复核完成' ? 'ok' : 'failed'"
                :data-testid="`case-status-${caseItem.caseId}`"
              >
                {{ caseStatusOf(caseItem) }}
              </span>
            </header>

            <div
              v-for="reason in caseItem.reasons"
              :key="reason.reasonId"
              class="review-reason"
              :class="`reason-${reason.status}`"
              :data-testid="`reason-${reason.reasonId}`"
              :data-effective="String(reason.effective)"
            >
              <header class="review-reason-head">
                <span class="reason-label">{{ reason.label }}</span>
                <span class="reason-status" :data-testid="`reason-status-${reason.reasonId}`">{{ reason.status }}</span>
              </header>
              <p class="reason-summary">{{ reason.summary }}</p>
              <p class="reason-basis">办理依据：{{ reason.detail }}</p>
              <p class="reason-meta">
                {{ reason.submittedScope }} · {{ reason.submittedBy }} · {{ formatTime(reason.submittedAt) }}
              </p>

              <div v-if="reason.effective && reason.status !== '已办结'" class="reason-form">
                <label class="reason-field">
                  <span>复核人</span>
                  <input v-model="draftOf(reason.reasonId).reviewer" :data-testid="`reason-reviewer-${reason.reasonId}`" placeholder="复核人姓名" />
                </label>
                <label class="reason-field">
                  <span>复核结论</span>
                  <textarea
                    v-model="draftOf(reason.reasonId).conclusion"
                    :data-testid="`reason-conclusion-${reason.reasonId}`"
                    rows="2"
                    placeholder="填写该理由的核查结论"
                  ></textarea>
                </label>
                <div class="reason-actions">
                  <button
                    class="btn"
                    data-testid="reason-save"
                    type="button"
                    @click="saveConclusion(reason.reasonId)"
                  >
                    留存待签
                  </button>
                  <button
                    class="btn primary"
                    data-testid="reason-close"
                    type="button"
                    @click="closeOneReason(reason.reasonId)"
                  >
                    办结该项
                  </button>
                </div>
              </div>

              <div v-else class="reason-done">
                <p v-if="reason.conclusion">
                  复核结论：{{ reason.conclusion }}（{{ reason.reviewer }}）
                </p>
                <p v-else-if="!reason.effective" class="reason-invalid-note">
                  该理由已被后续核对判定失效，保留历史但不再要求签收。
                </p>
              </div>

              <details class="reason-history">
                <summary>办理历史（{{ reason.history.length }}）</summary>
                <ol>
                  <li v-for="(event, index) in reason.history" :key="index">
                    {{ formatTime(event.at) }} · {{ event.action }} · {{ event.operator }} — {{ event.detail }}
                  </li>
                </ol>
              </details>
            </div>

            <footer
              v-if="casePendingOf(caseItem).length > 0"
              class="review-case-foot"
              :data-testid="`case-foot-${caseItem.caseId}`"
            >
              <label class="reason-field batch-reviewer">
                <span>合并办结复核人</span>
                <input v-model="batchReviewers[caseItem.caseId]" :data-testid="`case-reviewer-${caseItem.caseId}`" placeholder="复核人姓名" />
              </label>
              <button class="btn primary" data-testid="case-batch-close" type="button" @click="batchClose(caseItem)">
                合并办结本笔（{{ casePendingOf(caseItem).length }} 项待签收）
              </button>
            </footer>
          </article>
        </div>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import {
  type CrossFlowAction,
  type CrossFlowResult,
  getCrossFlowActions,
  runAllChecks,
} from '@/domain/cross-module'
import {
  type CrossCase,
  type CrossMarkReason,
  type SubmitScope,
  casePendingReasons,
  caseStatus,
  closeCaseReasons,
  closeReason,
  listCrossCases,
  pendingReasonCount,
  saveReviewConclusion,
  submitCrossMarks,
} from '@/domain/cross-case'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

// =====================================================
// 跨模块数据流：检查结果与受理台账
// =====================================================
const crossActions = ref<CrossFlowAction[]>(getCrossFlowActions())
const crossResult = ref<CrossFlowResult | null>(null)
const lastScope = ref<SubmitScope>('全部检查')
const lastMarkSummary = ref<{ marked: number; byModule: Record<string, number> }>({ marked: 0, byModule: {} })
const lastSubmitNotice = ref('')

const drawerOpen = ref(false)
const drawerTab = ref<'check' | 'review'>('check')
const crossCases = ref<CrossCase[]>([])
const caseFilter = ref('')
const reviewDrafts = reactive<Record<number, { reviewer: string; conclusion: string }>>({})
const batchReviewers = reactive<Record<number, string>>({})

function refreshCrossCases() {
  crossCases.value = listCrossCases()
  // 已留存的复核结论/复核人回填到表单，下一位复核员重开时能接着办
  for (const caseItem of crossCases.value) {
    for (const reason of caseItem.reasons) {
      if (reason.effective && reason.status !== '已办结') {
        const draft = ensureDraft(reason.reasonId)
        if (reason.reviewer && !draft.reviewer) draft.reviewer = reason.reviewer
        if (reason.conclusion && !draft.conclusion) draft.conclusion = reason.conclusion
      }
    }
  }
}

const allCases = computed(() => crossCases.value)

const visibleCases = computed(() => {
  const keyword = caseFilter.value.trim()
  return allCases.value
    .filter((caseItem) => {
      if (props.moduleKey === 'review') return true
      if (props.moduleKey === 'analysis') {
        return rows.value.some((row) => Number(row.id) === caseItem.analysisRowId)
      }
      return true
    })
    .filter((caseItem) => {
      if (!keyword) return true
      return caseItem.sampleNo.includes(keyword) || caseItem.analysisNo.includes(keyword) || String(caseItem.analysisRowId).includes(keyword)
    })
})

const pendingReasonTotal = computed(() => pendingReasonCount(allCases.value))

function caseStatusOf(caseItem: CrossCase) {
  return caseStatus(caseItem)
}

function casePendingOf(caseItem: CrossCase): CrossMarkReason[] {
  return casePendingReasons(caseItem)
}

function caseByAnalysisId(analysisRowId: number): CrossCase | undefined {
  return allCases.value.find((caseItem) => caseItem.analysisRowId === analysisRowId)
}

function openDrawer(tab: 'check' | 'review' = 'check') {
  drawerTab.value = tab
  drawerOpen.value = true
  refreshCrossCases()
}

function closeDrawer() {
  drawerOpen.value = false
}

function openCaseForAnalysis(analysisRowId: number) {
  refreshCrossCases()
  caseFilter.value = String(analysisRowId)
  openDrawer('review')
}

function runAllCrossChecks() {
  lastMarkSummary.value = { marked: 0, byModule: {} }
  lastSubmitNotice.value = ''
  lastScope.value = '全部检查'
  crossResult.value = runAllChecks()
}

function runSingleCrossCheck(action: CrossFlowAction) {
  lastMarkSummary.value = { marked: 0, byModule: {} }
  lastSubmitNotice.value = ''
  lastScope.value = '单项检查'
  crossResult.value = action.execute()
}

function clearCrossResult() {
  crossResult.value = null
  lastMarkSummary.value = { marked: 0, byModule: {} }
  lastSubmitNotice.value = ''
}

function applyCrossMark() {
  if (!crossResult.value) return
  const outcome = submitCrossMarks(crossResult.value, lastScope.value, '经办员')
  lastMarkSummary.value = { marked: outcome.marked, byModule: outcome.byModule }
  lastSubmitNotice.value =
    `受理新增 ${outcome.createdReasons} 项、重复合并 ${outcome.mergedReasons} 项、重新生效 ${outcome.reactivatedReasons} 项、` +
    `失效 ${outcome.invalidatedReasons} 项；涉及 ${outcome.touchedCaseIds.length} 笔分析。`
  refreshCrossCases()
  void reload()
}

function ensureDraft(reasonId: number) {
  if (!reviewDrafts[reasonId]) reviewDrafts[reasonId] = { reviewer: '', conclusion: '' }
  return reviewDrafts[reasonId]
}

function draftOf(reasonId: number) {
  return ensureDraft(reasonId)
}

function saveConclusion(reasonId: number) {
  const draft = draftOf(reasonId)
  const result = saveReviewConclusion(reasonId, draft.reviewer, draft.conclusion)
  errorMessage.value = result.ok ? '' : result.message
  if (result.ok) refreshCrossCases()
}

function closeOneReason(reasonId: number) {
  const draft = draftOf(reasonId)
  const result = closeReason(reasonId, draft.reviewer, draft.conclusion)
  errorMessage.value = result.ok ? '' : result.message
  if (result.ok) refreshCrossCases()
}

function batchClose(caseItem: CrossCase) {
  const reviewer = batchReviewers[caseItem.caseId] ?? ''
  const conclusions = Object.fromEntries(
    caseItem.reasons
      .filter((reason) => reason.effective && reason.status !== '已办结')
      .map((reason) => [reason.reasonId, draftOf(reason.reasonId).conclusion]),
  )
  const result = closeCaseReasons(caseItem.caseId, reviewer, conclusions)
  errorMessage.value = result.ok ? '' : result.message
  if (result.ok) refreshCrossCases()
}

function formatTime(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (isNaN(date.getTime())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// 另一个标签页提交/复核后，本页受理台账自动同步
function handleStorage(event: StorageEvent) {
  if (!event.key) return
  if (event.key.includes('cross-cases')) refreshCrossCases()
}

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
    refreshCrossCases()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(() => {
  void reload()
  refreshCrossCases()
  if (typeof window !== 'undefined') window.addEventListener('storage', handleStorage)
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('storage', handleStorage)
})
</script>
