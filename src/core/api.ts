// ============================================================
// 渲染层统一 API（对齐原项目 src/shared/api.ts 的 Api 契约）
// ============================================================
import { save as dialogSave, open as dialogOpen } from '@tauri-apps/plugin-dialog'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { Api } from '@shared/api'
import type {
  AdjustBox,
  AppConfig,
  AutoLocateResult,
  CorrectionAnalyzeRequest,
  CorrectionAnalysisSections,
  CorrectionInitPayload,
  GenerateStandardRequest,
  GradingEvent,
  GradingStatsPayload,
  HistoryDetailPayload,
  LanNode,
  LogEntry,
  QuestionRecord,
  Rect,
  Region,
  RegionKind,
  RichTextInitPayload,
  RichTextPastePayload,
  RichTextResultPayload,
  TestResult
} from '@shared/types'
import {
  EV,
  emit,
  listen,
  nativeAutomation,
  nativeFs,
  nativeImages,
  nativeOverlay,
  nativeWindows
} from './bridge'
import { callCore } from './rpc'
import { configStore } from './config'

/** 安全包装：把宿主抛出的异常转成可展示的结果对象 */
async function safeCall<T>(method: string, ...args: unknown[]): Promise<T | { __error: string }> {
  try {
    return await callCore<T>(method, ...args)
  } catch (err) {
    return { __error: err instanceof Error ? err.message : String(err) } as { __error: string }
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

async function currentLabel(): Promise<string> {
  try { return getCurrentWindow().label } catch { return 'sidebar' }
}

const api: Api = {
  // ---------------- 配置 ----------------
  async getConfig(): Promise<AppConfig> {
    return configStore.get()
  },
  async patchConfig(p): Promise<AppConfig> {
    return configStore.patch(p as Record<string, unknown>)
  },
  async exportConfig(): Promise<string | null> {
    const path = await dialogSave({
      title: '导出全部配置',
      defaultPath: `ai-grading-config-${today()}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (!path) return null
    await nativeFs.writeText(path, JSON.stringify(configStore.get(), null, 2))
    return path
  },
  async importConfig(): Promise<AppConfig | null> {
    const picked = await dialogOpen({
      title: '导入配置',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      multiple: false,
      directory: false
    })
    if (!picked || typeof picked !== 'string') return null
    const raw = JSON.parse(await nativeFs.readText(picked)) as AppConfig
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.providers)) throw new Error('文件格式不正确')
    return configStore.replace(raw)
  },

  // ---------------- 服务商 / 局域网 ----------------
  testProvider: (id) => safeCall<TestResult>('testProvider', id) as Promise<TestResult>,
  testLanNode: (node) => safeCall<TestResult>('testLanNode', node) as Promise<TestResult>,
  upsertLanNode: (node) => safeCall<AppConfig>('upsertLanNode', node) as Promise<AppConfig>,
  removeLanNode: (id) => safeCall<AppConfig>('removeLanNode', id) as Promise<AppConfig>,
  checkLanHealth: () => safeCall<LanNode[]>('checkLanHealth') as Promise<LanNode[]>,

  // ---------------- 答题区域 ----------------
  markRegion: (target: { kind: RegionKind; id?: string; label?: string }) =>
    safeCall<Region | null>('markRegion', target) as Promise<Region | null>,
  testRegionCapture: (regionId: string) =>
    safeCall<{ ok: boolean; dataUrl?: string; error?: string }>('testRegionCapture', regionId) as Promise<{ ok: boolean; dataUrl?: string; error?: string }>,
  autoLocateRegions: () => safeCall<AutoLocateResult>('autoLocateRegions') as Promise<AutoLocateResult>,
  adjustRegionBoxes: (boxes: AdjustBox[]) =>
    safeCall<Record<string, Rect> | null>('adjustRegionBoxes', boxes) as Promise<Record<string, Rect> | null>,

  // ---------------- 批改 ----------------
  gradingControl: (action: string, value?: unknown) =>
    safeCall<{ ok: boolean; message?: string }>('gradingControl', action, value) as Promise<{ ok: boolean; message?: string }>,
  getGradingStats: () => safeCall<GradingStatsPayload>('getGradingStats') as Promise<GradingStatsPayload>,
  getGradingHistory: () => safeCall<QuestionRecord[]>('getGradingHistory') as Promise<QuestionRecord[]>,
  getHistoryDetail: (sessionId: string, seq: number) =>
    safeCall<HistoryDetailPayload | null>('getHistoryDetail', sessionId, seq) as Promise<HistoryDetailPayload | null>,
  onGradingEvent(cb: (e: GradingEvent) => void): () => void {
    let un: (() => void) | null = null
    void listen<GradingEvent>(EV.GradingEvent, (e) => cb(e.payload)).then((u) => { un = u })
    return () => un?.()
  },
  generateAnalysis: () => safeCall<string>('generateAnalysis') as Promise<string>,
  getSavedAnalysis: () => safeCall<string>('getSavedAnalysis') as Promise<string>,
  async exportAnalysis(markdown: string): Promise<string | null> {
    if (!markdown?.trim()) throw new Error('报告内容为空')
    const path = await dialogSave({
      title: '导出答题报告',
      defaultPath: `答题报告-${today()}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    })
    if (!path) return null
    await nativeFs.writeText(path, markdown)
    return path
  },

  // ---------------- 日志 ----------------
  queryLogs: (opts) => callCore<LogEntry[]>('queryLogs', opts ?? {}),
  listLogDates: () => callCore<string[]>('listLogDates'),
  openLogsFolder: () => nativeFs.logsOpenFolder(),

  // ---------------- 自动化 ----------------
  calibrateAutomation: () => nativeAutomation.calibrate(),
  getAutomationStatus: () => nativeAutomation.status(),

  // ---------------- 应用 ----------------
  toggleSidebar: () => { void nativeWindows.toggleSidebar() },
  openSettings: (page?: string) => { void nativeWindows.navigate(page ?? '') },
  quitApp: () => { void nativeWindows.quit() },
  relaunchApp: () => { void nativeWindows.relaunch() },
  openExternal: (url: string) => { if (/^https?:\/\//i.test(url)) void nativeWindows.openExternal(url) },
  onNavigate(cb: (page: string) => void): () => void {
    let un: (() => void) | null = null
    void listen<string>(EV.Navigate, (e) => cb(e.payload)).then((u) => { un = u })
    return () => un?.()
  },

  // ---------------- 评分标准图片 ----------------
  async addStandardImage(standardId: string): Promise<string[]> {
    const picked = await dialogOpen({
      title: '选择要插入题目 / 答案 / 评分标准的图片',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp'] }],
      multiple: true,
      directory: false
    })
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : []
    if (!paths.length) return []
    return nativeImages.add(paths.slice(0, 6), standardId)
  },
  loadStandardImage: (relPath: string) => nativeImages.load(relPath),
  saveStandardImage: (dataUrl: string) => nativeImages.save(dataUrl),

  // ---------------- AI 生成 / 截图转录 ----------------
  generateStandard: (req: GenerateStandardRequest) => safeCall<string>('generateStandard', req) as Promise<string>,
  readClipboardImage: () => nativeAutomation.readImage(),
  captureScreen: (kind = 'region') =>
    callCore<{ dataUrl: string; width: number; height: number } | null>('captureScreen', kind),
  imageToMarkdown: (dataUrl: string) => safeCall<string>('imageToMarkdown', dataUrl) as Promise<string>,
  aiPolish: (text: string) =>
    safeCall<{ ok: boolean; text?: string; error?: string }>('aiPolish', text) as Promise<{ ok: boolean; text?: string; error?: string }>,

  // ---------------- Overlay ----------------
  overlaySubmit: (payload) => { void nativeOverlay.submit(payload) },
  overlayCancel: () => { void nativeOverlay.cancel() },
  overlayAdjustSubmit: (map) => { void nativeOverlay.adjustSubmit(map) },
  onOverlayInit(cb): void {
    void currentLabel().then(async (label) => {
      const raw = await nativeWindows.payload<{
        boxes?: AdjustBox[]
        display?: { x: number; y: number; width: number; height: number }
      }>(label)
      if (!raw) return
      const d = raw.display ?? { x: 0, y: 0, width: 0, height: 0 }
      // 框坐标为全局 DIP；bounds 为所在显示器的逻辑原点与尺寸，供窗口换算局部坐标
      cb({ bounds: { x: d.x, y: d.y, width: d.width, height: d.height }, boxes: raw.boxes ?? [] })
    })
  },

  // ---------------- AI 纠错 ----------------
  recognizeStudentAnswer: (dataUrl: string, seq: number) =>
    safeCall<{ ok: boolean; text?: string; error?: string }>('recognizeStudentAnswer', dataUrl, seq) as Promise<{ ok: boolean; text?: string; error?: string }>,
  correctionAnalyze: (req: CorrectionAnalyzeRequest) =>
    safeCall<{ ok: boolean; sections?: CorrectionAnalysisSections; error?: string }>('correctionAnalyze', req) as Promise<{ ok: boolean; sections?: CorrectionAnalysisSections; error?: string }>,
  correctionPolish: (text: string, record: QuestionRecord) =>
    safeCall<{ ok: boolean; text?: string; error?: string }>('correctionPolish', text, record) as Promise<{ ok: boolean; text?: string; error?: string }>,
  onCorrectionInit(cb): void {
    void nativeWindows.payload<CorrectionInitPayload>('correction').then((data) => { if (data) cb(data) })
  },
  onCorrectionStream(cb): () => void {
    let un: (() => void) | null = null
    void listen<{ kind: 'analyze' | 'polish'; delta: string }>(EV.CorrectionStream, (e) => cb(e.payload)).then((u) => { un = u })
    return () => un?.()
  },
  closeCorrection: () => { void callCore('closeCorrection') },

  // ---------------- 独立富文本编辑窗口 ----------------
  openRichText: (payload: RichTextInitPayload) => callCore<boolean>('openRichText', payload),
  onRichTextInit(cb): void {
    void nativeWindows.payload<RichTextInitPayload>('richtext').then((data) => { if (data) cb(data) })
  },
  submitRichText: (markdown: string) => { void callCore('submitRichText', markdown) },
  cancelRichText: () => { void callCore('cancelRichText') },
  onRichTextResult(cb: (r: RichTextResultPayload) => void): () => void {
    let un: (() => void) | null = null
    void listen<RichTextResultPayload>(EV.RichTextResult, (e) => cb(e.payload)).then((u) => { un = u })
    return () => un?.()
  },
  onRichTextPaste(cb: (p: RichTextPastePayload) => void): () => void {
    let un: (() => void) | null = null
    void listen<RichTextPastePayload>(EV.RichTextPaste, (e) => cb(e.payload)).then((u) => { un = u })
    return () => un?.()
  }
}

/** 富文本窗口自定义右键菜单使用：把粘贴指令广播给本窗口的编辑器 */
export function dispatchRichTextPaste(p: RichTextPastePayload): void {
  void emit(EV.RichTextPaste, p)
}

/** 供外部注入（兼容旧的 window.api 写法） */
export function installGlobalApi(): void {
  ;(window as unknown as { api: Api }).api = api
}

export { api }
export default api
