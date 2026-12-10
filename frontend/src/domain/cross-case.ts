/**
 * 跨模块数据流的受理台账与复核办理
 *
 * 设计口径：
 * - 一次「标记受影响记录」对同一条业务记录至多翻转一次 abnormal（沿用既有口径），
 *   同时按「目标记录 × 检查理由」生成受理理由；同一次分析命中多个理由时各理由独立可查。
 * - 单项检查与全部检查提交到同一份受理台账：自然键相同且仍生效的理由不重复受理，
 *   后一次提交不会让复核人为同一原因签两次。
 * - 每次提交都按当前全量数据重新核对：已经不成立的旧理由标记为「已失效」，
 *   但失效理由不影响同一笔分析下其他仍需复核的理由。
 * - 理由级状态：待办 → 待签（留存复核结论）→ 已办结；数据不再支撑时进入已失效。
 *   一笔分析下仍有生效理由未办结时，整笔分析不得显示复核完成。
 */

import { loadCrossStore, resetCrossStore, updateCrossStore } from '@/data/cross-store'
import type { CrossCaseStoreData } from '@/data/cross-store'
import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  applyCrossModuleMark,
  runAllChecks,
  type CrossFlowCheck,
  type CrossFlowResult,
} from './cross-module'

export type ReasonStatus = '待办' | '待签' | '已办结' | '已失效'
export type CaseStatus = '待复核' | '复核完成'
export type SubmitScope = '单项检查' | '全部检查'

export interface CrossReasonEvent {
  at: string
  action: string
  operator: string
  detail: string
}

export interface CrossMarkReason {
  reasonId: number
  /** 自然键：检查 id + 目标模块 + 目标记录 id，同一原因重复提交据此判重 */
  reasonKey: string
  checkId: string
  triggerModule: string
  targetModule: string
  type: CrossFlowCheck['type']
  /** 理由名称，复核席按具体理由找到真实标记依据 */
  label: string
  summary: string
  detail: string
  triggerRowId: number
  status: ReasonStatus
  /** 仍生效 = 未被后续核对判定为失效 */
  effective: boolean
  conclusion: string
  reviewer: string
  submittedBy: string
  submittedScope: SubmitScope
  submittedAt: string
  history: CrossReasonEvent[]
}

export interface CrossCase {
  caseId: number
  /** 受理挂在具体分析记录上，结果复核与检查面板共用同一笔受理 */
  analysisRowId: number
  sampleNo: string
  analysisNo: string
  createdAt: string
  reasons: CrossMarkReason[]
}

export interface SubmitCrossMarksResult {
  marked: number
  byModule: Record<string, number>
  createdReasons: number
  mergedReasons: number
  reactivatedReasons: number
  invalidatedReasons: number
  touchedCaseIds: number[]
  cases: CrossCase[]
}

export interface ReviewActionResult {
  ok: boolean
  message: string
  case: CrossCase | null
}

/** 触发模块 → 复核席可见的具体理由名称 */
const REASON_LABELS: Record<string, string> = {
  sample: '样品关联缺失',
  curve: '标准曲线系数异常',
  qc: '质控样偏离超标',
  parallel: '平行样偏差超标',
  reagent: '试剂过期',
  blank: '空白超限',
  solution: '标准溶液过期',
  room: '环境异常（温湿度）',
  instrument: '仪器检定过期',
  waste: '废液累积量超标',
}

export function reasonLabel(triggerModule: string): string {
  return REASON_LABELS[triggerModule] ?? `${triggerModule}跨模块异常`
}

function nowText(): string {
  return new Date().toISOString()
}

function naturalKey(check: CrossFlowCheck, targetRowId: number): string {
  return `${check.id}::${check.targetModule}::${targetRowId}`
}

function findAnalysis(rowId: number): EntryRow | undefined {
  return listRows('analysis').find((row) => Number(row.id) === Number(rowId))
}

// =====================================================
// 查询
// =====================================================

export function listCrossCases(): CrossCase[] {
  return loadCrossStore().cases
}

export function getCrossCase(caseId: number): CrossCase | undefined {
  return listCrossCases().find((item) => item.caseId === Number(caseId))
}

export function getCaseByAnalysis(analysisRowId: number): CrossCase | undefined {
  return listCrossCases().find((item) => item.analysisRowId === Number(analysisRowId))
}

export function effectiveReasons(caseItem: CrossCase): CrossMarkReason[] {
  return caseItem.reasons.filter((reason) => reason.effective)
}

export function caseStatus(caseItem: CrossCase): CaseStatus {
  const effective = effectiveReasons(caseItem)
  if (effective.length === 0) return '复核完成'
  return effective.every((reason) => reason.status === '已办结') ? '复核完成' : '待复核'
}

export function casePendingReasons(caseItem: CrossCase): CrossMarkReason[] {
  return effectiveReasons(caseItem).filter((reason) => reason.status === '待办' || reason.status === '待签')
}

export function pendingReasonCount(cases: CrossCase[] = listCrossCases()): number {
  return cases.reduce((sum, caseItem) => sum + casePendingReasons(caseItem).length, 0)
}

// =====================================================
// 提交标记：标记 + 受理判重 + 失效核对，一次完成
// =====================================================

/**
 * 提交一次跨模块标记。
 * - result：本次单项/全部检查得到的结果
 * - scope：来源（单项检查 / 全部检查），仅用于留痕
 */
export function submitCrossMarks(
  result: CrossFlowResult,
  scope: SubmitScope,
  operator: string,
): SubmitCrossMarksResult {
  // 既有口径不变：同一条记录本次至多翻转一次 abnormal
  const markResult = applyCrossModuleMark(result)

  // 以当前全量数据为准做一次核对，保证失效判定不被本次提交范围限制
  const live = runAllChecks()
  const liveKeys = new Set<string>()
  for (const check of live.checks) {
    if (check.ok) continue
    for (const rowId of check.affectedRowIds) {
      liveKeys.add(naturalKey(check, Number(rowId)))
    }
  }

  const outcome = {
    marked: markResult.marked,
    byModule: markResult.byModule,
    createdReasons: 0,
    mergedReasons: 0,
    reactivatedReasons: 0,
    invalidatedReasons: 0,
    touchedCaseIds: [] as number[],
    cases: [] as CrossCase[],
  }

  const data = updateCrossStore((store: CrossCaseStoreData): CrossCaseStoreData => {
    const ensureCase = (analysisRowId: number): CrossCase => {
      let caseItem = store.cases.find((item) => item.analysisRowId === Number(analysisRowId))
      if (!caseItem) {
        store.caseSeq += 1
        const analysis = findAnalysis(analysisRowId)
        caseItem = {
          caseId: store.caseSeq,
          analysisRowId: Number(analysisRowId),
          sampleNo: String(analysis?.['样品编号'] ?? ''),
          analysisNo: String(analysis?.['登记编号'] ?? analysis?.id ?? ''),
          createdAt: nowText(),
          reasons: [],
        }
        store.cases.push(caseItem)
      }
      if (!outcome.touchedCaseIds.includes(caseItem.caseId)) {
        outcome.touchedCaseIds.push(caseItem.caseId)
      }
      return caseItem
    }

    for (const check of result.checks) {
      if (check.ok) continue
      for (const rawRowId of check.affectedRowIds) {
        const targetRowId = Number(rawRowId)
        const key = naturalKey(check, targetRowId)
        const caseItem = ensureCase(targetRowId)
        const existing = caseItem.reasons.find((reason) => reason.reasonKey === key)
        if (existing) {
          existing.history.push({
            at: nowText(),
            action: '重复提交合并',
            operator,
            detail: `${scope}再次命中同一理由，沿用原受理，不重复产生办理事项。`,
          })
          if (!existing.effective) {
            // 旧理由曾失效但本次检查又实际命中：恢复为待办
            existing.effective = true
            existing.status = '待办'
            existing.history.push({
              at: nowText(),
              action: '理由重新生效',
              operator,
              detail: '该理由在本次检查中再次成立，恢复为待复核事项。',
            })
            outcome.reactivatedReasons += 1
          } else {
            outcome.mergedReasons += 1
          }
          continue
        }

        store.reasonSeq += 1
        caseItem.reasons.push({
          reasonId: store.reasonSeq,
          reasonKey: key,
          checkId: check.id,
          triggerModule: check.triggerModule,
          targetModule: check.targetModule,
          type: check.type,
          label: reasonLabel(check.triggerModule),
          summary: check.summary,
          detail: check.detail,
          triggerRowId: check.triggerRowId,
          status: '待办',
          effective: true,
          conclusion: '',
          reviewer: '',
          submittedBy: operator,
          submittedScope: scope,
          submittedAt: nowText(),
          history: [
            {
              at: nowText(),
              action: '标记受理',
              operator,
              detail: `${scope}命中「${reasonLabel(check.triggerModule)}」，标记并受理到本笔分析。`,
            },
          ],
        })
        outcome.createdReasons += 1
      }
    }

    // 全量核对：当前数据已不支撑的旧理由一律失效，但不掩盖其他仍生效的理由
    for (const caseItem of store.cases) {
      for (const reason of caseItem.reasons) {
        if (!reason.effective) continue
        if (liveKeys.has(reason.reasonKey)) continue
        reason.effective = false
        reason.status = '已失效'
        reason.history.push({
          at: nowText(),
          action: '理由失效',
          operator,
          detail: '最新检查已不再命中该理由，标记为失效并保留历史，不再要求复核签收。',
        })
        outcome.invalidatedReasons += 1
      }
    }

    return store
  })

  outcome.cases = data.cases
  return outcome
}

// =====================================================
// 复核办理
// =====================================================

function mutateReason(
  reasonId: number,
  operator: string,
  conclusion: string,
  nextStatus: ReasonStatus,
  action: string,
  detail: string,
): ReviewActionResult {
  let targetCase: CrossCase | null = null
  let message = ''
  let ok = true
  updateCrossStore((store) => {
    for (const caseItem of store.cases) {
      const reason = caseItem.reasons.find((item) => item.reasonId === Number(reasonId))
      if (!reason) continue
      targetCase = caseItem
      if (!reason.effective) {
        ok = false
        message = '该理由已失效，不能再签收；请办理本笔分析下其他仍生效的理由。'
        return store
      }
      if (nextStatus === '已办结') {
        if (reason.status !== '待办' && reason.status !== '待签') {
          ok = false
          message = '该理由已办结，无需重复签收。'
          return store
        }
        if (!conclusion.trim() || !operator.trim()) {
          ok = false
          message = '办结需要填写复核人和复核结论。'
          return store
        }
      }
      reason.reviewer = operator.trim() || reason.reviewer
      reason.conclusion = conclusion.trim() || reason.conclusion
      reason.status = nextStatus
      reason.history.push({ at: nowText(), action, operator, detail })
      message = action
      return store
    }
    ok = false
    message = '没有找到对应的受理理由。'
    return store
  })
  return { ok, message, case: targetCase }
}

/** 留存复核结论但先不办结：材料作为本次待签，等其余理由齐备后合并办结 */
export function saveReviewConclusion(reasonId: number, reviewer: string, conclusion: string): ReviewActionResult {
  if (!reviewer.trim() || !conclusion.trim()) {
    return { ok: false, message: '留存待签需要填写复核人和复核结论。', case: null }
  }
  return mutateReason(reasonId, reviewer, conclusion, '待签', '留存待签', '复核结论已留存，等待其余理由齐备后合并办结。')
}

/** 直接办结单个理由（空白核查先回来时可先办结空白一项） */
export function closeReason(reasonId: number, reviewer: string, conclusion: string): ReviewActionResult {
  return mutateReason(reasonId, reviewer, conclusion, '已办结', '复核办结', '复核结论已确认，该理由办结。')
}

export interface BatchCloseResult {
  ok: boolean
  message: string
  closed: number
  case: CrossCase | null
}

/**
 * 合并办结一笔分析下所有仍生效且未办结的理由。
 * 每个理由都必须已有结论（现场填写或此前留存），否则整笔不予办结。
 */
export function closeCaseReasons(caseId: number, reviewer: string, conclusions: Record<number, string> = {}): BatchCloseResult {
  let targetCase: CrossCase | null = null
  let closed = 0
  const result: BatchCloseResult = { ok: true, message: '', closed: 0, case: null }
  updateCrossStore((store) => {
    const caseItem = store.cases.find((item) => item.caseId === Number(caseId))
    if (!caseItem) {
      result.ok = false
      result.message = '没有找到这笔受理。'
      return store
    }
    targetCase = caseItem
    const pending = casePendingReasons(caseItem)
    if (pending.length === 0) {
      result.ok = false
      result.message = '本笔分析没有待签收的生效理由。'
      return store
    }
    if (!reviewer.trim()) {
      result.ok = false
      result.message = '合并办结需要填写复核人。'
      return store
    }
    for (const reason of pending) {
      const conclusion = (conclusions[reason.reasonId] ?? reason.conclusion ?? '').trim()
      if (!conclusion) {
        result.ok = false
        result.message = `理由「${reason.label}」还没有复核结论，不能合并办结。`
        return store
      }
    }
    for (const reason of pending) {
      const conclusion = (conclusions[reason.reasonId] ?? reason.conclusion).trim()
      reason.reviewer = reviewer.trim()
      reason.conclusion = conclusion
      reason.status = '已办结'
      reason.history.push({
        at: nowText(),
        action: '合并办结',
        operator: reviewer.trim(),
        detail: '本笔分析各理由结论齐备，随本次复核一并办结。',
      })
      closed += 1
    }
    return store
  })
  result.closed = closed
  result.case = targetCase
  if (result.ok) result.message = `已合并办结 ${closed} 项理由。`
  return result
}

export function resetCrossCases(): void {
  resetCrossStore()
}
