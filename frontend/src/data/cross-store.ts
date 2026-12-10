import type { CrossCase } from '@/domain/cross-case'

// 跨模块数据流「受理台账」独立于业务条目存储：
// 业务条目仍放在 lab-analysis-desk:entries，受理/复核过程放在这里，
// 刷新、重开浏览器都还在；不同标签页通过 storage 事件互相同步。
const CROSS_STORAGE_KEY = 'lab-analysis-desk:cross-cases'

export interface CrossCaseStoreData {
  cases: CrossCase[]
  caseSeq: number
  reasonSeq: number
}

function emptyData(): CrossCaseStoreData {
  return { cases: [], caseSeq: 0, reasonSeq: 0 }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): CrossCaseStoreData {
  if (typeof window === 'undefined' || !window.localStorage) {
    return emptyData()
  }
  const raw = window.localStorage.getItem(CROSS_STORAGE_KEY)
  if (!raw) return emptyData()
  try {
    const parsed = JSON.parse(raw) as Partial<CrossCaseStoreData>
    return {
      cases: Array.isArray(parsed.cases) ? (parsed.cases as CrossCase[]) : [],
      caseSeq: Number(parsed.caseSeq) || 0,
      reasonSeq: Number(parsed.reasonSeq) || 0,
    }
  } catch {
    return emptyData()
  }
}

// 读穿透：不做模块级缓存，保证另一个标签页/另一次提交落盘后立刻可见。
export function loadCrossStore(): CrossCaseStoreData {
  return readStorage()
}

export function saveCrossStore(data: CrossCaseStoreData): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  window.localStorage.setItem(CROSS_STORAGE_KEY, JSON.stringify(data))
}

export function updateCrossStore(mutate: (data: CrossCaseStoreData) => CrossCaseStoreData): CrossCaseStoreData {
  const next = mutate(clone(readStorage()))
  saveCrossStore(next)
  return next
}

export function resetCrossStore(): CrossCaseStoreData {
  const empty = emptyData()
  saveCrossStore(empty)
  return empty
}

export function crossStorageKey(): string {
  return CROSS_STORAGE_KEY
}
