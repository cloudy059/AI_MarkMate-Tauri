import type { AppConfig } from '@shared/types'

export function genId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<unknown> ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K]
}

/** 递归合并：对象深合并，数组与标量整体替换 */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === undefined || patch === null) return base
  if (Array.isArray(base) || Array.isArray(patch) || typeof base !== 'object' || typeof patch !== 'object') {
    return patch as T
  }
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const b = (base as Record<string, unknown>)[k]
    result[k] =
      b !== undefined && b !== null && typeof b === 'object' && !Array.isArray(b) &&
      typeof v === 'object' && v !== null && !Array.isArray(v)
        ? deepMerge(b, v)
        : v
  }
  return result as T
}

/** 打分范围固定为 0～总分（兼容旧配置） */
export function normalizeScoreRange(cfg: AppConfig): void {
  if (!cfg.scoreConfig) return
  const total = Number(cfg.scoreConfig.total)
  cfg.scoreConfig.min = 0
  cfg.scoreConfig.max = Number.isFinite(total) ? Math.max(0, total) : 0
}

/** 保留一位小数（分值统一显示） */
export function round1(n: number): number {
  return Math.round(n * 10) / 10
}
