// ============================================================
// 侧边栏 / 设置页共享组合式函数与工具
//  - useConfig：configStore 的 Vue 响应式包装（shallowRef + onChange）
//  - useGrading：批改事件流 / 统计 / 控制
//  - 通用文案、时间格式化、safeCall 结果还原
// ============================================================
import { onMounted, onUnmounted, ref, shallowRef } from 'vue'
import api from '@/core/api'
import { configStore } from '@/core/config'
import type {
  AppConfig,
  GradingEvent,
  GradingState,
  GradingStats,
  QuestionRecord
} from '@shared/types'

// ---------------- 通用工具 ----------------

let idSeq = 0
/** 生成短 id（渲染层用，不依赖主进程） */
export function genId(prefix = 'r'): string {
  idSeq += 1
  return `${prefix}_${Date.now().toString(36)}${idSeq.toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

/** 把宿主 safeCall 包装出的 { __error } 还原为异常 */
export function unwrap<T>(r: T | { __error: string }): T {
  if (r && typeof r === 'object' && '__error' in (r as Record<string, unknown>)) {
    throw new Error(String((r as { __error: string }).__error))
  }
  return r as T
}

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function fmtTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export function fmtDateTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

// ---------------- 文案表（照抄原项目） ----------------

export const STATE_INFO: Record<GradingState, { label: string; tag: string }> = {
  idle: { label: '空闲', tag: '' },
  ready: { label: '就绪', tag: 'tag--primary' },
  capturing: { label: '截取题目', tag: 'tag--primary' },
  recognizing: { label: '识别作答内容', tag: 'tag--primary' },
  scoring: { label: 'AI 评分中', tag: 'tag--primary' },
  scoring2: { label: '第二模型评分中', tag: 'tag--primary' },
  arbitrating: { label: '等待人工仲裁', tag: 'tag--warning' },
  awaiting_submit: { label: '等待提交', tag: 'tag--success' },
  submitting: { label: '填分提交中', tag: 'tag--primary' },
  waiting_next: { label: '等待下一题', tag: 'tag--primary' },
  paused_sameQuestion: { label: '疑似未翻页', tag: 'tag--danger' },
  paused_notAdvanced: { label: '未翻页暂停', tag: 'tag--danger' },
  paused_provider: { label: '服务异常暂停', tag: 'tag--danger' },
  paused_parseFailed: { label: '待人工给分', tag: 'tag--danger' },
  paused_manual: { label: '手动暂停', tag: 'tag--warning' },
  paused_error: { label: '异常暂停', tag: 'tag--danger' }
}

export const MODE_DESC: Record<string, string> = {
  A: '整图直接提交多模态模型，一步完成识别与评分；适配字迹潦草、含公式图表的主观题。',
  B: '本机识图模型提取文字与 LaTeX 后再评分，全程数据不出本地。',
  C: '云端识图模型识别后再评分，适配本地算力不足的批量场景。'
}

export const GRADING_MODE_DESC: Record<string, string> = {
  trial: '通过人工纠正AI评分，完善评分标准',
  unattended: '无人值守模式，适合大批量挂机',
  double: '两个独立模型分别评分取平均，分差超阈值触发人工仲裁'
}

export const MODE_LABEL: Record<string, string> = {
  A: '多模态直评',
  B: '本机OCR二次评分',
  C: '云端OCR二次评分'
}

export const GRADING_MODE_LABEL: Record<string, string> = {
  trial: '试改',
  unattended: '无人值守',
  double: '双评'
}

export const PHASE_LABEL: Record<string, { label: string; tag: string }> = {
  session: { label: '会话', tag: 'tag--primary' },
  capture: { label: '截题', tag: 'tag--primary' },
  ocr: { label: '识别', tag: 'tag--primary' },
  score: { label: '评分', tag: 'tag--success' },
  score2: { label: '双评', tag: 'tag--primary' },
  parse: { label: '解析', tag: 'tag--warning' },
  submit: { label: '提交', tag: 'tag--warning' },
  state: { label: '状态', tag: '' },
  region: { label: '区域', tag: '' },
  automation: { label: '键鼠', tag: '' },
  rubric: { label: '生成细则', tag: 'tag--primary' },
  app: { label: '应用', tag: '' },
  ipc: { label: 'IPC', tag: '' },
  preset: { label: '预设', tag: 'tag--primary' }
}

// ---------------- 业务宿主启动（模块级，仅一次） ----------------

let coreStartedFlag = false
/** SidebarView.onMounted 调用：保证 startCore 全局仅启动一次（窗口隐藏不销毁） */
export function shouldStartCore(): boolean {
  if (coreStartedFlag) return false
  coreStartedFlag = true
  return true
}

// ---------------- 配置仓库 ----------------

type PatchArg = Parameters<typeof configStore.patch>[0]

let cfgInitPromise: Promise<void> | null = null

/**
 * 配置初始化：只在首次执行。
 * 侧边栏窗口 onMounted 会先 await startCore()（内部已 configStore.init），
 * 因此其余窗口内组件挂载时 isReady() 已为 true，直接返回，绝不重复 init。
 */
export function ensureConfig(): Promise<void> {
  if (configStore.isReady()) return Promise.resolve()
  if (!cfgInitPromise) {
    cfgInitPromise = configStore
      .init()
      .then(() => {})
      .catch((err) => {
        cfgInitPromise = null
        throw err
      })
  }
  return cfgInitPromise
}

/**
 * configStore.get() 同步镜像 + onChange 订阅；patch 同步立即生效并异步持久化。
 * autoInit=false 用于侧边栏主界面：其 onMounted 会先 await startCore()（内部已 init），
 * 避免与宿主启动并发重复 init；其余设置页组件挂载时 isReady 已为 true，直接返回。
 */
export function useConfig(autoInit = true) {
  const cfg = shallowRef<AppConfig>(configStore.get())
  let off: (() => void) | null = null

  onMounted(async () => {
    if (autoInit) await ensureConfig()
    cfg.value = configStore.get()
    off = configStore.onChange((c) => {
      cfg.value = c
    })
  })

  onUnmounted(() => {
    off?.()
    off = null
  })

  const patch = (p: PatchArg): AppConfig => configStore.patch(p)
  const reload = (): void => {
    cfg.value = configStore.get()
  }

  return { cfg, patch, reload }
}

// ---------------- 批改运行时 ----------------

export interface ArbitrateInfo {
  record: QuestionRecord
  threshold: number
}

export interface AutoImplInfo {
  impl: 'nut' | 'shell'
  ok: boolean
  message: string
}

export interface NoticeInfo {
  type: 'info' | 'success' | 'warning' | 'error'
  text: string
}

/** 订阅主进程事件流，维护状态 / 倒计时 / 统计 / 最近记录 / 仲裁 / 轻提示 */
export function useGrading() {
  const state = ref<GradingState>('idle')
  const message = ref('')
  const countdown = ref(0)
  const stats = ref<GradingStats | null>(null)
  const lastRecord = ref<QuestionRecord | null>(null)
  const arbitrate = ref<ArbitrateInfo | null>(null)
  const autoImpl = ref<AutoImplInfo | null>(null)
  const notice = ref<NoticeInfo | null>(null)

  let noticeTimer: ReturnType<typeof setTimeout> | null = null
  let offEvent: (() => void) | null = null

  const showNotice = (type: NoticeInfo['type'], text: string, ms = 4200): void => {
    notice.value = { type, text }
    if (noticeTimer) clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => {
      notice.value = null
    }, ms)
  }

  /** 批改控制指令（safeCall 结果已还原） */
  const control = async (
    action: string,
    value?: unknown
  ): Promise<{ ok: boolean; message?: string }> => {
    try {
      const r = unwrap(await api.gradingControl(action, value))
      if (!r.ok && r.message) showNotice('warning', r.message)
      return r
    } catch (err) {
      const text = errMsg(err)
      showNotice('error', text)
      return { ok: false, message: text }
    }
  }

  /** 启动时（startCore 之后）拉取一次宿主统计与状态 */
  const refreshStats = async (): Promise<void> => {
    try {
      const p = unwrap(await api.getGradingStats())
      state.value = p.state
      stats.value = p.stats
      lastRecord.value = p.lastRecord
    } catch {
      /* 启动阶段取统计失败不阻塞界面 */
    }
  }

  onMounted(() => {
    offEvent = api.onGradingEvent((e: GradingEvent) => {
      switch (e.type) {
        case 'state':
          state.value = e.state
          message.value = e.message ?? ''
          countdown.value = 0
          if (e.state === 'awaiting_submit') arbitrate.value = null
          break
        case 'countdown':
          countdown.value = e.secondsLeft
          break
        case 'record':
          lastRecord.value = e.record
          break
        case 'arbitrate':
          arbitrate.value = { record: e.record, threshold: e.threshold }
          break
        case 'stats':
          stats.value = e.stats
          break
        case 'error':
          showNotice(e.recoverable ? 'error' : 'warning', e.message)
          break
        case 'automationImpl':
          autoImpl.value = { impl: e.impl, ok: e.ok, message: e.message }
          if (!e.ok) showNotice('warning', `键鼠自动化：${e.message}`)
          break
      }
    })
  })

  onUnmounted(() => {
    offEvent?.()
    offEvent = null
    if (noticeTimer) clearTimeout(noticeTimer)
  })

  return {
    state,
    message,
    countdown,
    stats,
    lastRecord,
    arbitrate,
    autoImpl,
    notice,
    showNotice,
    control,
    refreshStats
  }
}
