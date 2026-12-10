// @ts-nocheck
/**
 * 跨模块受理台账测试
 *
 * 覆盖重构口径：
 * 1. 一次标记对同一条记录只翻转一次 abnormal（多理由命中不重复计数）
 * 2. 单项与全部检查提交到同一笔受理，同原因不重复受理、不要求签两次
 * 3. 后一次全量核对可使旧理由失效，但失效不掩盖其他仍需复核的理由
 * 4. 复核席可先办结空白一项，也可留存待签后合并办结
 * 5. 仍有生效理由待办时，整笔分析不得显示复核完成
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { runAllChecks, runChecks } from './cross-module'
import {
  caseStatus,
  casePendingReasons,
  closeCaseReasons,
  closeReason,
  effectiveReasons,
  getCaseByAnalysis,
  listCrossCases,
  pendingReasonCount,
  resetCrossCases,
  saveReviewConclusion,
  submitCrossMarks,
} from './cross-case'

function makeRow(overrides: Partial<EntryRow> & Record<string, unknown>): EntryRow {
  return {
    id: overrides.id ?? 1,
    status: overrides.status ?? '已确认',
    pending: overrides.pending ?? false,
    abnormal: overrides.abnormal ?? false,
    ...overrides,
  } as EntryRow
}

function seedModule(key: string, rows: EntryRow[]) {
  saveRows(key, rows)
}

/** 构造一条同时命中空白超限与温湿度异常的分析记录场景 */
function seedBlankAndRoomScenario() {
  seedModule('sample', [makeRow({ id: 1, status: '已确认', '样品编号': 'S-100' })])
  seedModule('project', [makeRow({ id: 1, status: '已确认', '样品编号': 'S-100' })])
  seedModule('analysis', [
    makeRow({ id: 10, status: '已确认', abnormal: false, '样品编号': 'S-100', '检测值': '12.5', '方法编号': 'COD-M', '登记编号': 'AN-10' }),
  ])
  seedModule('blank', [
    makeRow({ id: 20, status: '已确认', '空白编号': 'B-1', '检测指标': 'COD', '空白值': '0.05' }),
  ])
  seedModule('room', [
    makeRow({ id: 30, status: '已确认', '房间编号': 'R-1', '温度读数': '35', '湿度读数': '55' }),
  ])
  // 其余模块清空，避免噪声检查
  for (const key of ['curve', 'qc', 'parallel', 'reagent', 'solution', 'instrument', 'waste', 'review']) {
    seedModule(key, [])
  }
}

beforeEach(() => {
  resetCrossCases()
  seedBlankAndRoomScenario()
})

describe('标记口径：一条记录多理由只标记一次', () => {
  it('空白超限与温湿度异常同时命中时，一次标记只把该记录翻转一次 abnormal', () => {
    const result = runAllChecks()
    const blankCheck = result.checks.find((c) => c.id === 'blank-exceed-20')
    const roomCheck = result.checks.find((c) => c.id === 'room-abnormal-30')
    expect(blankCheck.affectedRowIds).toContain(10)
    expect(roomCheck.affectedRowIds).toContain(10)

    const outcome = submitCrossMarks(result, '全部检查', '经办员甲')
    expect(outcome.marked).toBe(1)
    expect(outcome.byModule['analysis']).toBe(1)
  })

  it('但受理台账按理由分别留痕，复核员能按具体理由找到依据', () => {
    submitCrossMarks(runAllChecks(), '全部检查', '经办员甲')
    const caseItem = getCaseByAnalysis(10)
    expect(caseItem).toBeDefined()
    const labels = caseItem.reasons.map((r) => r.label).sort()
    expect(labels).toEqual(['环境异常（温湿度）', '空白超限'])
    for (const reason of caseItem.reasons) {
      expect(reason.detail.length).toBeGreaterThan(0)
      expect(reason.effective).toBe(true)
      expect(reason.status).toBe('待办')
    }
  })
})

describe('单项与全部检查共用同一笔受理', () => {
  it('先单项后全部：同一原因不重复产生受理，mergedReasons 计数', () => {
    const single = submitCrossMarks(runChecks(['blank']), '单项检查', '经办员甲')
    expect(single.createdReasons).toBe(1)

    const all = submitCrossMarks(runAllChecks(), '全部检查', '经办员乙')
    // 空白理由已存在 → 合并；环境理由新增
    expect(all.mergedReasons).toBe(1)
    expect(all.createdReasons).toBe(1)

    const caseItem = getCaseByAnalysis(10)
    expect(caseItem.reasons).toHaveLength(2)
    const blankReason = caseItem.reasons.find((r) => r.checkId === 'blank-exceed-20')
    expect(blankReason.history.some((h) => h.action === '重复提交合并')).toBe(true)
  })

  it('复核人不需要为同一原因签两次：重复提交后理由仍只有一个待办', () => {
    submitCrossMarks(runChecks(['blank']), '单项检查', '经办员甲')
    submitCrossMarks(runChecks(['blank']), '单项检查', '经办员乙')
    const caseItem = getCaseByAnalysis(10)
    const blankReasons = caseItem.reasons.filter((r) => r.checkId === 'blank-exceed-20')
    expect(blankReasons).toHaveLength(1)
    expect(casePendingReasons(caseItem)).toHaveLength(1)
    expect(pendingReasonCount()).toBe(1)
  })
})

describe('失效理由不掩盖仍需复核的原因', () => {
  it('环境恢复正常后重新全量核对：环境理由失效，空白理由保持待办', () => {
    submitCrossMarks(runAllChecks(), '全部检查', '经办员甲')
    // 另一人刷新环境记录：温湿度回到正常区间
    seedModule('room', [
      makeRow({ id: 30, status: '已确认', '房间编号': 'R-1', '温度读数': '24', '湿度读数': '55' }),
    ])
    const second = submitCrossMarks(runAllChecks(), '全部检查', '经办员乙')
    expect(second.invalidatedReasons).toBe(1)

    const caseItem = getCaseByAnalysis(10)
    const roomReason = caseItem.reasons.find((r) => r.checkId === 'room-abnormal-30')
    const blankReason = caseItem.reasons.find((r) => r.checkId === 'blank-exceed-20')
    expect(roomReason.effective).toBe(false)
    expect(roomReason.status).toBe('已失效')
    expect(blankReason.effective).toBe(true)
    expect(blankReason.status).toBe('待办')
    // 整笔分析仍有生效理由待办，不能显示复核完成
    expect(caseStatus(caseItem)).toBe('待复核')
    expect(pendingReasonCount()).toBe(1)
  })

  it('失效理由重新命中时恢复为待办并留痕', () => {
    submitCrossMarks(runAllChecks(), '全部检查', '经办员甲')
    seedModule('room', [
      makeRow({ id: 30, status: '已确认', '房间编号': 'R-1', '温度读数': '24', '湿度读数': '55' }),
    ])
    submitCrossMarks(runAllChecks(), '全部检查', '经办员乙')
    // 环境再次异常
    seedModule('room', [
      makeRow({ id: 30, status: '已确认', '房间编号': 'R-1', '温度读数': '36', '湿度读数': '55' }),
    ])
    const third = submitCrossMarks(runAllChecks(), '全部检查', '经办员丙')
    expect(third.reactivatedReasons).toBe(1)
    const caseItem = getCaseByAnalysis(10)
    const roomReason = caseItem.reasons.find((r) => r.checkId === 'room-abnormal-30')
    expect(roomReason.effective).toBe(true)
    expect(roomReason.status).toBe('待办')
    expect(roomReason.history.some((h) => h.action === '理由重新生效')).toBe(true)
  })

  it('全部理由失效后整笔分析显示复核完成，历史仍可查', () => {
    submitCrossMarks(runAllChecks(), '全部检查', '经办员甲')
    seedModule('blank', [makeRow({ id: 20, status: '已确认', '空白编号': 'B-1', '检测指标': 'COD', '空白值': '0.001' })])
    seedModule('room', [makeRow({ id: 30, status: '已确认', '房间编号': 'R-1', '温度读数': '24', '湿度读数': '55' })])
    submitCrossMarks(runAllChecks(), '全部检查', '经办员乙')
    const caseItem = getCaseByAnalysis(10)
    expect(effectiveReasons(caseItem)).toHaveLength(0)
    expect(caseStatus(caseItem)).toBe('复核完成')
    expect(caseItem.reasons).toHaveLength(2) // 历史保留
  })
})

describe('复核办理：先办结一项与合并办结', () => {
  beforeEach(() => {
    submitCrossMarks(runAllChecks(), '全部检查', '经办员甲')
  })

  it('空白核查先回来：可先办结空白，环境一项留给复核席', () => {
    const caseItem = getCaseByAnalysis(10)
    const blankReason = caseItem.reasons.find((r) => r.checkId === 'blank-exceed-20')
    const result = closeReason(blankReason.reasonId, '复核员张三', '空白复测合格，空白项办结')
    expect(result.ok).toBe(true)

    const refreshed = getCaseByAnalysis(10)
    const done = refreshed.reasons.find((r) => r.reasonId === blankReason.reasonId)
    expect(done.status).toBe('已办结')
    const room = refreshed.reasons.find((r) => r.checkId === 'room-abnormal-30')
    expect(room.status).toBe('待办')
    expect(caseStatus(refreshed)).toBe('待复核')
  })

  it('环境理由仍待办时，整笔分析不能显示复核完成', () => {
    const caseItem = getCaseByAnalysis(10)
    const blankReason = caseItem.reasons.find((r) => r.checkId === 'blank-exceed-20')
    closeReason(blankReason.reasonId, '复核员张三', '空白项办结')
    expect(caseStatus(getCaseByAnalysis(10))).toBe('待复核')
  })

  it('空白结论可留作待签材料，等环境齐备后合并办结', () => {
    let caseItem = getCaseByAnalysis(10)
    const blankReason = caseItem.reasons.find((r) => r.checkId === 'blank-exceed-20')
    const saved = saveReviewConclusion(blankReason.reasonId, '复核员李四', '空白复测合格，待环境结论合并')
    expect(saved.ok).toBe(true)

    caseItem = getCaseByAnalysis(10)
    const waiting = caseItem.reasons.find((r) => r.reasonId === blankReason.reasonId)
    expect(waiting.status).toBe('待签')
    expect(waiting.conclusion).toContain('空白复测合格')
    // 待签仍是待签收事项
    expect(casePendingReasons(caseItem)).toHaveLength(2)

    // 环境结论齐备，合并办结
    const roomReason = caseItem.reasons.find((r) => r.checkId === 'room-abnormal-30')
    const batch = closeCaseReasons(caseItem.caseId, '复核员李四', {
      [roomReason.reasonId]: '环境恢复正常，环境项办结',
    })
    expect(batch.ok).toBe(true)
    expect(batch.closed).toBe(2)

    const finished = getCaseByAnalysis(10)
    expect(caseStatus(finished)).toBe('复核完成')
    expect(finished.reasons.every((r) => r.status === '已办结')).toBe(true)
  })

  it('合并办结时若缺少结论则整笔不予办结', () => {
    const caseItem = getCaseByAnalysis(10)
    const result = closeCaseReasons(caseItem.caseId, '复核员李四', {})
    expect(result.ok).toBe(false)
    expect(caseStatus(getCaseByAnalysis(10))).toBe('待复核')
  })

  it('已失效理由不能再签收', () => {
    let caseItem = getCaseByAnalysis(10)
    const roomReason = caseItem.reasons.find((r) => r.checkId === 'room-abnormal-30')
    seedModule('room', [makeRow({ id: 30, status: '已确认', '房间编号': 'R-1', '温度读数': '24', '湿度读数': '55' })])
    submitCrossMarks(runAllChecks(), '全部检查', '经办员乙')

    const result = closeReason(roomReason.reasonId, '复核员王五', '尝试办结失效项')
    expect(result.ok).toBe(false)
  })

  it('已办结理由重复办结被拒绝', () => {
    const caseItem = getCaseByAnalysis(10)
    const blankReason = caseItem.reasons.find((r) => r.checkId === 'blank-exceed-20')
    closeReason(blankReason.reasonId, '复核员张三', '结论')
    const again = closeReason(blankReason.reasonId, '复核员张三', '再次结论')
    expect(again.ok).toBe(false)
  })

  it('下一位复核员能看到已提交结论与仍需签收的理由', () => {
    const caseItem = getCaseByAnalysis(10)
    const blankReason = caseItem.reasons.find((r) => r.checkId === 'blank-exceed-20')
    saveReviewConclusion(blankReason.reasonId, '复核员李四', '空白复测合格')

    const reopened = listCrossCases()[0]
    const waiting = reopened.reasons.find((r) => r.reasonId === blankReason.reasonId)
    expect(waiting.status).toBe('待签')
    expect(waiting.conclusion).toBe('空白复测合格')
    const stillPending = casePendingReasons(reopened).map((r) => r.label)
    expect(stillPending).toContain('环境异常（温湿度）')
  })
})

describe('阈值与受影响记录口径不变', () => {
  it('空白值 0.01 不超标、温湿度临界值不触发，正常结果保持无检查项', () => {
    seedModule('blank', [makeRow({ id: 20, status: '已确认', '空白编号': 'B-1', '检测指标': 'COD', '空白值': '0.01' })])
    seedModule('room', [makeRow({ id: 30, status: '已确认', '房间编号': 'R-1', '温度读数': '30', '湿度读数': '80' })])
    const result = runAllChecks()
    expect(result.checks.filter((c) => c.id.startsWith('blank-exceed'))).toHaveLength(0)
    expect(result.checks.filter((c) => c.id.startsWith('room-abnormal'))).toHaveLength(0)
    expect(result.hasFailed).toBe(false)
  })

  it('没有失败检查时提交不产生受理', () => {
    seedModule('blank', [makeRow({ id: 20, status: '已确认', '空白编号': 'B-1', '检测指标': 'COD', '空白值': '0.001' })])
    seedModule('room', [makeRow({ id: 30, status: '已确认', '房间编号': 'R-1', '温度读数': '24', '湿度读数': '55' })])
    const outcome = submitCrossMarks(runAllChecks(), '全部检查', '经办员甲')
    expect(outcome.createdReasons).toBe(0)
    expect(listCrossCases()).toHaveLength(0)
  })
})
