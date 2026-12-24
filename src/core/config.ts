// ============================================================
// 配置存储：默认值 / 迁移 / 跨窗口同步（Rust 负责落盘，TS 负责 Schema）
// ============================================================
import {
  CURRENT_CONFIG_VERSION,
  normalizeScoringStandard,
  type AppConfig,
  type ProviderConfig,
  type ProviderKind
} from '@shared/types'
import { VENDOR_PRESETS } from '@/core/ai/registry'
import { EV, listen, nativeConfig, nativeWindows } from './bridge'
import { deepMerge, normalizeScoreRange, type DeepPartial } from './utils'
import { logger } from './logger'

/** 固定 ID 的默认配置：保证多窗口首次初始化得到完全一致的服务商 ID */
export function defaultConfig(): AppConfig {
  const cloudKinds: ProviderKind[] = [
    'qwen', 'zhipu', 'doubao', 'moonshot', 'deepseek', 'openai', 'gemini', 'xfyun', 'xiaomi', 'minimax'
  ]
  // 自定义接口不再默认占位，需要时通过「+ 新增自定义中转」添加
  const kinds: ProviderKind[] = [...cloudKinds, 'ollama', 'lmstudio']
  const providers: ProviderConfig[] = kinds.map((kind) => {
    const p = VENDOR_PRESETS[kind]
    return {
      id: `prov_${kind}`,
      name: p.name,
      kind,
      baseUrl: p.baseUrl,
      apiKey: '',
      chatModel: p.chatModel,
      visionModel: p.visionModel,
      ocrModel: p.ocrModel,
      timeoutMs: 120000,
      enabled: false
    }
  })
  return {
    version: CURRENT_CONFIG_VERSION,
    providers,
    lanNodes: [],
    workflow: {
      mode: 'A',
      roles: {
        grader: { source: 'cloud', providerId: 'prov_qwen' },
        grader2: null,
        ocr: { source: 'local', providerId: 'prov_ollama' }
      },
      gradingMode: 'trial',
      unattendedDelaySec: 0,
      doubleDelaySec: 5,
      doubleThreshold: 2,
      deepThink: { enabled: false, level: 2 },
      nextDelayMs: 2000,
      plannedCount: 0,
      rulesPrompt: '你是一位严谨且富有经验的阅卷老师。请依据评分标准对学生作答进行评分，做到客观、一致、可解释。'
    },
    regions: {},
    subQuestions: [],
    scoreConfig: { total: 10, min: 0, max: 10, step: 1 },
    scoringStandards: Array.from({ length: 10 }, () => null),
    activeStandardIndex: 0,
    presets: [],
    settings: {
      hotkeyToggle: 'Control+Shift+G',
      sidebarHidden: false,
      sidebarPos: null,
      theme: 'light',
      uiLanguage: 'zh-CN',
      simpleMode: false
    },
    onboardingDone: false
  }
}

/** 读取任意来源的配置并做迁移 / 默认值补齐 */
export function normalizeConfig(input: unknown): AppConfig {
  const merged = deepMerge(defaultConfig(), input) as AppConfig
  merged.version = CURRENT_CONFIG_VERSION
  if ((merged.workflow.gradingMode as string) === 'normal') {
    merged.workflow.gradingMode = 'unattended'
    const savedWf = (input as { workflow?: Record<string, unknown> } | null)?.workflow
    if (savedWf?.unattendedDelaySec === undefined) merged.workflow.unattendedDelaySec = 5
  }
  const names: Record<string, string> = {
    '豆包（火山方舟）': '豆包',
    'Kimi（月之暗面）': 'Kimi',
    '自定义中转接口': '自定义接口',
    'Ollama（本机）': 'Ollama',
    'LM Studio（本机）': 'LM Studio'
  }
  for (const p of merged.providers ?? []) {
    const n = names[p.name]
    if (n) p.name = n
  }
  // 豆包默认模型升级：仅迁移仍停留在旧预设值的字段，用户自定义模型保持不动
  const doubaoDefaults = VENDOR_PRESETS.doubao
  const oldDoubaoModel = 'doubao-seed-2-0-lite-260428'
  for (const p of merged.providers ?? []) {
    if (p.kind !== 'doubao') continue
    if (!p.chatModel?.trim() || p.chatModel === oldDoubaoModel) p.chatModel = doubaoDefaults.chatModel
    if (!p.visionModel?.trim() || p.visionModel === oldDoubaoModel) p.visionModel = doubaoDefaults.visionModel
    if (p.ocrModel === oldDoubaoModel) p.ocrModel = doubaoDefaults.ocrModel
  }
  // 迁移旧配置里从未填写过的空白自定义接口占位（已配置的保留）
  const customPreset = VENDOR_PRESETS.custom
  merged.providers = (merged.providers ?? []).filter((p) => {
    if (p.kind !== 'custom') return true
    const untouched =
      !p.enabled &&
      !p.apiKey?.trim() &&
      !p.chatModel?.trim() &&
      !p.visionModel?.trim() &&
      !p.ocrModel?.trim() &&
      (!p.baseUrl?.trim() || p.baseUrl === customPreset.baseUrl)
    return !untouched
  })
  const arr = Array.isArray(merged.scoringStandards) ? [...merged.scoringStandards] : []
  while (arr.length < 10) arr.push(null)
  arr.length = 10
  merged.scoringStandards = arr.map(normalizeScoringStandard)
  merged.activeStandardIndex = Math.min(Math.max(merged.activeStandardIndex ?? 0, 0), 9)
  if (!['light', 'teal', 'warm', 'candy'].includes(merged.settings.theme)) {
    merged.settings.theme = 'light'
  }
  normalizeScoreRange(merged)
  return merged
}

class ConfigStore {
  private data: AppConfig = defaultConfig()
  private ready = false
  private initPromise: Promise<AppConfig> | null = null
  private listeners = new Set<(cfg: AppConfig) => void>()

  init(): Promise<AppConfig> {
    if (this.ready) return Promise.resolve(this.data)
    if (this.initPromise) return this.initPromise
    this.initPromise = (async () => {
      try {
        const raw = await nativeConfig.get()
        this.data = normalizeConfig(raw ?? {})
        if (!raw || !Array.isArray(raw.providers)) {
          await nativeConfig.replace(this.data)
        }
      } catch (err) {
        logger.warn({ phase: 'config', error: `读取配置失败，使用默认配置：${String(err)}` })
        this.data = defaultConfig()
      }
      this.ready = true
      // Rust 落盘后会广播，所有窗口（含 core）保持同一份配置
      void listen<AppConfig>(EV.ConfigChanged, (e) => {
        this.data = normalizeConfig(e.payload)
        for (const fn of this.listeners) fn(this.data)
      })
      return this.data
    })()
    return this.initPromise
  }

  get(): AppConfig {
    return this.data
  }

  isReady(): boolean {
    return this.ready
  }

  onChange(fn: (cfg: AppConfig) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** 本地乐观更新 + Rust 落盘：保证同步代码（状态机）读到的是最新值 */
  patch(partial: DeepPartial<AppConfig> | Record<string, unknown>): AppConfig {
    const before = this.data.settings.hotkeyToggle
    // regions 必须整体替换（避免深合并让已删除区域的旧 phys 字段复活）
    const p = partial as Record<string, unknown>
    const regions = p && typeof p === 'object' && 'regions' in p && p.regions && !Array.isArray(p.regions)
    const rest = regions ? { ...p, regions: undefined } : p
    const merged = deepMerge(this.data, rest) as AppConfig
    if (regions) merged.regions = p.regions as AppConfig['regions']
    this.data = normalizeConfig(merged)
    const next = this.data.settings.hotkeyToggle
    if (next !== before) void nativeWindows.setHotkey(next)
    for (const fn of this.listeners) fn(this.data)
    // Rust 的 config_patch 是深合并：删除 regions 里的键会被旧值复活。
    // 涉及 regions 整体替换时必须走 config_replace，保证落盘与广播都反映删除结果。
    const save = regions ? nativeConfig.replace(this.data) : nativeConfig.patch(partial)
    void save.catch((err) => logger.warn({ phase: 'config', error: `保存配置失败：${String(err)}` }))
    return this.data
  }

  replace(next: AppConfig): AppConfig {
    this.data = normalizeConfig(next)
    void nativeWindows.setHotkey(this.data.settings.hotkeyToggle)
    for (const fn of this.listeners) fn(this.data)
    void nativeConfig.replace(next).catch((err) => logger.warn({ phase: 'config', error: `保存配置失败：${String(err)}` }))
    return this.data
  }
}

export const configStore = new ConfigStore()
