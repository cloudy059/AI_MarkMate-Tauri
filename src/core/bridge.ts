// ============================================================
// Rust 原生能力桥：所有 Tauri 命令统一为 invoke(cmd, { payload })
// ------------------------------------------------------------
// 约定：
//  * 每个 Rust #[tauri::command] 只接收一个名为 payload 的参数（JSON 对象）
//  * 所有坐标均为「逻辑像素 / DIP」，DPI 换算由 Rust 侧完成
//  * 所有图片以 data:image/png;base64,... 的 dataUrl 传递
// ============================================================
import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { listen, emit, emitTo, type UnlistenFn } from '@tauri-apps/api/event'
import type { AppConfig, LogEntry } from '@shared/types'

/** 是否运行在 Tauri 环境（浏览器 dev 模式下为 false，便于纯前端调试） */
export const IS_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** 统一调用：所有命令单参数 payload */
export async function call<T = unknown>(cmd: string, payload: Record<string, unknown> = {}): Promise<T> {
  return tauriInvoke<T>(cmd, { payload })
}

/** 需要额外顶层参数（如流式 Channel）时使用 */
export async function callRaw<T = unknown>(cmd: string, args: Record<string, unknown>): Promise<T> {
  return tauriInvoke<T>(cmd, args)
}

export { emit, emitTo, listen }
export type { UnlistenFn }

/** 事件名常量（core 窗口 ↔ UI 窗口 ↔ Rust） */
export const EV = {
  // RPC：UI → core（业务逻辑宿主，等价于 Electron 主进程）
  RpcRequest: 'rpc:request',
  RpcResult: 'rpc:result:',
  // 批改
  GradingEvent: 'grading:event',
  GradingStats: 'grading:stats',
  // 配置变更（Rust → 全部窗口）
  ConfigChanged: 'config:changed',
  // 导航 / 窗口
  Navigate: 'app:navigate',
  RichTextResult: 'richtext:result',
  RichTextPaste: 'richtext:paste',
  CorrectionStream: 'correction:stream',
  AutomationStatus: 'automation:status',
  OverlaySubmit: 'overlay:submit',
  OverlayAdjustSubmit: 'overlay:adjustSubmit',
  OverlayCancel: 'overlay:cancel'
} as const

// ---------------- 配置 ----------------
export const nativeConfig = {
  get: () => call<AppConfig | null>('config_get'),
  patch: (patch: unknown) => call<AppConfig>('config_patch', { patch }),
  replace: (next: AppConfig) => call<AppConfig>('config_replace', { next }),
  path: () => call<string>('config_path')
}

// ---------------- 网络（AI 接口；由 Rust 发出，绕过 WebView CORS） ----------------
export interface HttpRequestPayload {
  url: string
  method: string
  headers: Record<string, string>
  body?: string | null
  timeoutMs: number
}
export interface HttpResponse {
  status: number
  body: string
}

// ---------------- 屏幕 ----------------
export interface DisplayInfo {
  id: number
  name: string
  x: number
  y: number
  width: number
  height: number
  scaleFactor: number
  primary: boolean
}
export interface CaptureResult {
  dataUrl: string
  width: number
  height: number
}

export const nativeScreen = {
  displays: () => call<DisplayInfo[]>('get_displays'),
  region: (p: { x: number; y: number; w: number; h: number; displayId: number; maxWidth?: number }) =>
    call<CaptureResult>('screenshot_region', p),
  full: (p: { maxWidth?: number } = {}) => call<CaptureResult>('screenshot_full', p)
}

// ---------------- 电源保护（批改期间防息屏 / 防睡眠） ----------------
export const nativePower = {
  keepAwake: (active: boolean) => call<void>('set_keep_awake', { active })
}

// ---------------- 键鼠自动化 / 剪贴板 ----------------
export interface AutomationStatus {
  impl: 'native' | 'none'
  ok: boolean
  message: string
}
export const nativeAutomation = {
  status: () => call<AutomationStatus>('automation_status'),
  calibrate: () => call<AutomationStatus>('automation_calibrate'),
  click: (x: number, y: number) => call<void>('automation_click', { x, y }),
  key: (key: string, modifiers: string[] = []) => call<void>('automation_key', { key, modifiers }),
  type: (text: string) => call<void>('automation_type', { text }),
  mousePos: () => call<{ x: number; y: number }>('automation_mouse_pos'),
  readText: () => call<string>('clipboard_read_text'),
  writeText: (text: string) => call<void>('clipboard_write_text', { text }),
  readImage: () => call<{ dataUrl: string } | null>('clipboard_read_image')
}

// ---------------- 日志 / 文件 ----------------
export const nativeFs = {
  writeText: (path: string, content: string) => call<void>('fs_write_text', { path, content }),
  readText: (path: string) => call<string>('fs_read_text', { path }),
  logsAppend: (entry: Partial<LogEntry>) => call<void>('logs_append', { entry }),
  logsQuery: (opts: { date?: string; sessionId?: string } = {}) => call<LogEntry[]>('logs_query', opts),
  logsDates: () => call<string[]>('logs_dates'),
  logsOpenFolder: () => call<void>('logs_open_folder'),
  captureSave: (standardIndex: number, sessionId: string, seq: number, dataUrl: string) =>
    call<string | null>('capture_save', { standardIndex, sessionId, seq, dataUrl }),
  capturePath: (standardIndex: number, sessionId: string, seq: number) =>
    call<string>('capture_path', { standardIndex, sessionId, seq }),
  captureLoad: (standardIndex: number, sessionId: string, seq: number) =>
    call<string | null>('capture_load', { standardIndex, sessionId, seq }),
  historyLoad: (standardIndex: number) => call<string>('history_load', { standardIndex }),
  historySave: (standardIndex: number, json: string) =>
    call<void>('history_save', { standardIndex, json }),
  analysisLoad: (standardIndex: number) => call<string>('analysis_load', { standardIndex }),
  analysisSave: (standardIndex: number, markdown: string) =>
    call<void>('analysis_save', { standardIndex, markdown }),
  statsLoad: (standardIndex: number) => call<string>('stats_load', { standardIndex }),
  statsSave: (standardIndex: number, json: string) =>
    call<void>('stats_save', { standardIndex, json })
}

// ---------------- 评分标准图片 ----------------
export const nativeImages = {
  add: (paths: string[], standardId: string) => call<string[]>('image_add', { paths, standardId }),
  load: (relPath: string) => call<string>('image_load', { relPath }),
  save: (dataUrl: string) => call<string>('image_save', { dataUrl })
}

// ---------------- 窗口 ----------------
export interface WindowOptions {
  label: string
  route: string
  title?: string
  width?: number
  height?: number
  x?: number
  y?: number
  minWidth?: number
  minHeight?: number
  decorations?: boolean
  transparent?: boolean
  alwaysOnTop?: boolean
  skipTaskbar?: boolean
  resizable?: boolean
  center?: boolean
  visible?: boolean
  focused?: boolean
  /** 窗口初始化数据：窗口内通过 window_payload 命令按 label 取回，避免加载时序竞争 */
  payload?: unknown
}
export const nativeWindows = {
  open: (opt: WindowOptions) => call<boolean>('window_open', opt as unknown as Record<string, unknown>),
  close: (label: string) => call<void>('window_close', { label }),
  closePrefix: (prefix: string) => call<void>('window_close_prefix', { prefix }),
  payload: <T = unknown>(label: string) => call<T | null>('window_payload', { label }),
  toggleSidebar: (force?: 'show' | 'hide') => call<void>('window_toggle_sidebar', { force: force ?? null }),
  setSidebarMode: (simple: boolean) => call<void>('window_set_sidebar_mode', { simple }),
  navigate: (page: string) => call<void>('window_navigate', { page }),
  show: (label: string) => call<void>('window_show', { label }),
  hide: (label: string) => call<void>('window_hide', { label }),
  setHotkey: (hotkey: string) => call<{ ok: boolean; error?: string }>('hotkey_set', { hotkey }),
  quit: () => call<void>('app_quit'),
  relaunch: () => call<void>('app_relaunch'),
  openExternal: (url: string) => call<void>('open_external', { url })
}

// ---------------- Overlay ----------------
export const nativeOverlay = {
  submit: (payload: { rect?: { x: number; y: number; w: number; h: number }; point?: { x: number; y: number } }) =>
    call<void>('overlay_submit', { payload }),
  adjustSubmit: (map: Record<string, { x: number; y: number; w: number; h: number }>) =>
    call<void>('overlay_adjust_submit', { map }),
  cancel: () => call<void>('overlay_cancel')
}
