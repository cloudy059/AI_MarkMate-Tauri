// ============================================================
// 设置页键归一化（语义照抄原项目 settings/pages/index.tsx）
// 主设置页只有两个合并页：models（AI 服务商 + 模型与规则）、
// marking（评分标准 + 答题区域），页内再按「key:分区」直达分区。
// 预设方案与批改日志属于附属页，仅从主页「通用设置」进入，
// 不出现在设置页顶部导航中。
// ============================================================

/** 外部未指定页面时的兜底页（不再经过菜单列表） */
export const DEFAULT_SETTINGS_PAGE = 'marking:standards'

export interface SettingsPageDef {
  key: string
  label: string
}

/** 主设置页：AI 服务商与模型（服务商 / 模型与规则同页）、评分标准与答题区域（同页） */
export const SETTINGS_PAGES: SettingsPageDef[] = [
  { key: 'models', label: 'AI 服务商与模型' },
  { key: 'marking', label: '评分标准与答题区域' }
]

/** 附属设置页：仅由主页「通用设置」中的入口打开 */
export const AUX_SETTINGS_PAGES: SettingsPageDef[] = [
  { key: 'presets', label: '预设方案' },
  { key: 'logs', label: '批改日志' }
]

/** 全部可解析页键（含附属页，保证通用设置入口与导航事件不会回落默认页） */
export const ALL_SETTINGS_PAGES: SettingsPageDef[] = [...SETTINGS_PAGES, ...AUX_SETTINGS_PAGES]

/** 解析「key:分区」页键中的分区名 */
export function parseSection(page: string): string | undefined {
  const i = page.indexOf(':')
  return i >= 0 ? page.slice(i + 1) : undefined
}

/** 解析「key:分区」页键中的基础页名 */
export function parseBase(page: string): string {
  return page.split(':')[0]
}

/** 旧页键 → 合并页分区键（外部导航沿用旧键时自动映射） */
export function normalizeSettingsPage(p: string): string {
  switch (p) {
    case 'providers':
      return 'models:providers'
    case 'workflow':
      return 'models:workflow'
    case 'standards':
    case 'score':
      return 'marking:standards'
    case 'regions':
    case 'sub-questions':
    case 'subs-score':
      return 'marking:regions'
    // 旧引导页键回落到默认页
    case 'onboarding':
      return DEFAULT_SETTINGS_PAGE
    default:
      return p
  }
}

export function settingsPageByKey(key: string): SettingsPageDef | undefined {
  const base = parseBase(key)
  return ALL_SETTINGS_PAGES.find((p) => p.key === base)
}

/** 兜底：未知页键回落到默认页，避免设置视图空白 */
export function ensureSettingsPage(p: string): string {
  return settingsPageByKey(p) ? p : DEFAULT_SETTINGS_PAGE
}
