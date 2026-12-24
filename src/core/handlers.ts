// ============================================================
// 业务处理器：等价于原项目 src/main/ipc/index.ts
// 注册在侧边栏（逻辑宿主）窗口，供所有窗口通过 rpc.callCore 调用
// ============================================================
import type {
  AdjustBox,
  AppConfig,
  AutoLocateResult,
  CorrectionAnalyzeRequest,
  CorrectionAnalysisSections,
  GenerateStandardRequest,
  GradingStatsPayload,
  LanNode,
  LogEntry,
  Rect,
  Region,
  RegionKind,
  RichTextInitPayload,
  TestResult
} from '@shared/types'
import { EV, IS_TAURI, emit, nativeFs, nativePower } from './bridge'
import { configStore } from './config'
import { logger } from './logger'
import { automation } from './automation'
import { captureRegion, ScreenImage } from './screenshot'
import { runOcr } from './grading/pipeline'
import { serveCore, type RpcHandlers } from './rpc'
import { testLanNode, testProvider } from '@/core/ai/connection-test'
import { lanBalancer } from '@/core/ai/lan-balancer'
import { autoLocateRegions } from '@/core/ai/auto-locate'
import { resolveProviderRef } from '@/core/ai/resolve'
import { buildThinkingParams } from '@/core/ai/registry'
import { gradingEngine, type ControlAction } from '@/core/grading/state-machine'
import { runCorrectionAnalysis, runReasonPolish } from '@/core/grading/correction'
import { runAnalysis } from '@/core/grading/analysis'
import {
  adjustRegionBoxes,
  broadcastGradingEvent,
  cancelRichText,
  captureScreenFull,
  captureScreenRegion,
  closeCorrectionWindow,
  markRegion,
  openRichTextEditor,
  submitRichText
} from './windows'

/** 富文本字段送模型前规整：嵌入图替换为占位、剥离 HTML 标签 */
function stripRichText(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\((?:stdimg:\/\/|data:)[^)]+\)/g, '[图]')
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?\/?>/g, '')
    .trim()
}

function upsertLanNode(node: LanNode): AppConfig {
  const cfg = configStore.get()
  const idx = cfg.lanNodes.findIndex((n) => n.id === node.id)
  const next = idx >= 0 ? cfg.lanNodes.map((n, i) => (i === idx ? node : n)) : [...cfg.lanNodes, node]
  return configStore.patch({ lanNodes: next })
}

function removeLanNode(id: string): AppConfig {
  return configStore.patch({ lanNodes: configStore.get().lanNodes.filter((n) => n.id !== id) })
}

async function markAndPersist(target: { kind: RegionKind; id?: string; label?: string }): Promise<Region | null> {
  const region = await markRegion(target)
  if (region) {
    const regions = { ...configStore.get().regions, [region.id]: region }
    await configStore.patch({ regions })
    logger.info({
      phase: 'region',
      detail: `标记「${region.label}」: (${region.rect.x},${region.rect.y},${region.rect.w}×${region.rect.h}) DPI=${region.scaleAtMark}`
    })
  }
  return region
}

async function testRegionCapture(regionId: string): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
  const region = configStore.get().regions[regionId]
  if (!region) return { ok: false, error: '该区域尚未标记' }
  const img = await captureRegion(region.rect, region.displayId)
  const small = await img.resize({ width: 640 })
  return { ok: true, dataUrl: small.toDataURL() }
}

async function generateStandard(req: GenerateStandardRequest): Promise<string> {
  const stem = req.questionStem?.trim() ?? ''
  const answer = req.referenceAnswer?.trim() ?? ''
  if (!stem && !answer) throw new Error('请先在「题目题干」或「参考答案」中填写内容，再生成评分标准')
  const cfg = configStore.get()
  const target = resolveProviderRef(cfg.workflow.roles.grader, 'chat')
  const think = buildThinkingParams(target.providerKind ?? 'custom')
  const model = think.modelOverride ?? target.model
  const lines = [
    '你是一位资深教研专家，擅长依据题目与参考答案制定严谨、可操作的评分标准。',
    '',
    '请根据下面已给出的【题目题干】与【参考答案】起草一份评分标准，要求：',
    '1. 使用 Markdown 格式，直接输出评分标准正文，不要额外说明、不要复述题目与答案',
    '2. 严格依据题干的设问与参考答案的解题步骤/要点拆分得分点，每个得分点写明分值、判定条件与可给/不给的边界',
    '3. 按「总体评分原则 → 分档或分步得分点 → 常见扣分点与宽容处理」组织；各得分点分值之和必须等于满分',
    '4. 不得引入题干与参考答案之外的知识点或额外答案；答案中的等价表述、不同解法要说明如何给分',
    '5. 数学公式用 LaTeX 表示（行内 $...$、独立 $$...$$），内容具体、可执行，AI 批卷时可直接对照执行',
    '',
    `【满分】${req.totalScore} 分`,
    stem ? `【题目题干】\n${stripRichText(stem)}` : '【题目题干】（未提供，请依据参考答案合理推断）',
    answer ? `【参考答案】\n${stripRichText(answer)}` : '【参考答案】（未提供，请依据题目题干合理拟定要点）',
    req.extraRequirement?.trim() ? `【补充要求】\n${req.extraRequirement.trim()}` : '',
    '',
    '请直接输出评分标准正文。'
  ]
  const res = await target.adapter.chat({
    model,
    system: '你是命题与评价专家，依据题干与参考答案输出结构清晰、分值闭合的 Markdown 评分标准。',
    prompt: lines.filter(Boolean).join('\n'),
    timeoutMs: target.timeoutMs,
    extra: think.extra
  })
  logger.info({ phase: 'rubric', provider: target.name, model, latencyMs: res.latencyMs, detail: 'AI 生成评分标准（题干 + 参考答案）' })
  return res.text
}

async function imageToMarkdown(dataUrl: string): Promise<string> {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) throw new Error('无效的图片数据')
  const cfg = configStore.get()
  let target: ReturnType<typeof resolveProviderRef>
  try {
    target = resolveProviderRef(cfg.workflow.roles.ocr, 'ocr')
  } catch {
    target = resolveProviderRef(cfg.workflow.roles.grader, 'vision')
  }
  const think = buildThinkingParams(target.providerKind ?? 'custom')
  const model = think.modelOverride ?? target.model
  const res = await target.adapter.chat({
    model,
    system:
      '你是专业的文档转录助手。将图片中的内容精确转写为 Markdown：\n' +
      '1. 数学公式一律用 LaTeX 表示（行内 $...$、独立公式 $$...$$）\n' +
      '2. 保持原有层级结构，用标题、有序/无序列表组织内容\n' +
      '3. 表格用 Markdown 表格语法\n' +
      '4. 直接输出正文本身，不要添加任何解释、前言或代码围栏',
    prompt: '请把这张图片中的全部内容完整转写为 Markdown 文本（公式用 LaTeX），不要遗漏任何文字。',
    imageDataUrls: [dataUrl],
    timeoutMs: target.timeoutMs,
    extra: think.extra
  })
  logger.info({ phase: 'docOcr', provider: target.name, model, latencyMs: res.latencyMs, detail: `截图转 Markdown：${res.text.length} 字` })
  return res.text
}

/** 纠错窗口：识别答题卡中的学生作答（LaTeX），OCR 角色不可用时回退到视觉转录 */
async function recognizeStudentAnswer(dataUrl: string, seq: number): Promise<{ ok: boolean; text?: string; error?: string }> {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) throw new Error('无效的图片数据')
  const img = await ScreenImage.from(dataUrl)
  try {
    const out = await runOcr(img, configStore.get(), seq || 0)
    return { ok: true, text: out.text }
  } catch (err) {
    logger.warn({ phase: 'ocr', seq: seq || 0, detail: `专用 OCR 不可用，回退视觉转录：${err instanceof Error ? err.message : String(err)}` })
    return { ok: true, text: await imageToMarkdown(dataUrl) }
  }
}

/** 富文本工具栏：通用 AI 润色，保留 Markdown 与 LaTeX，不推送纠错流式事件 */
async function aiPolish(text: string): Promise<{ ok: boolean; text?: string; error?: string }> {
  if (typeof text !== 'string' || !text.trim()) throw new Error('无内容可润色')
  const out = await runReasonPolish(text, 0, () => undefined)
  return { ok: true, text: out }
}

async function correctionAnalyze(req: CorrectionAnalyzeRequest): Promise<{ ok: boolean; sections?: CorrectionAnalysisSections; error?: string }> {
  if (!req?.record || !Array.isArray(req.teacherScores)) throw new Error('纠错分析参数不完整')
  const { sections } = await runCorrectionAnalysis(req, (delta) => {
    void emit(EV.CorrectionStream, { kind: 'analyze', delta })
  })
  return { ok: true, sections }
}

async function correctionPolish(text: string, record: { seq?: number }): Promise<{ ok: boolean; text?: string; error?: string }> {
  if (typeof text !== 'string' || !text.trim()) throw new Error('无评分理由可润色')
  const out = await runReasonPolish(text, record?.seq ?? 0, (delta) => {
    void emit(EV.CorrectionStream, { kind: 'polish', delta })
  })
  return { ok: true, text: out }
}

async function closeCorrection(): Promise<boolean> {
  const wasAwaiting = gradingEngine.getState() === 'awaiting_submit'
  await closeCorrectionWindow()
  if (wasAwaiting) gradingEngine.notifyCorrectionClosed()
  return true
}

export const handlers: RpcHandlers = {
  testProvider: (id: string) => {
    const p = configStore.get().providers.find((x) => x.id === id)
    if (!p) throw new Error('未找到该服务商')
    return testProvider(p)
  },
  testLanNode: (node: LanNode) => testLanNode(node),
  upsertLanNode: (node: LanNode) => upsertLanNode(node),
  removeLanNode: (id: string) => removeLanNode(id),
  checkLanHealth: () => lanBalancer.checkAll(),

  markRegion: (target: { kind: RegionKind; id?: string; label?: string }) => markAndPersist(target),
  testRegionCapture: (id: string) => testRegionCapture(id),
  autoLocateRegions: () => autoLocateRegions(),
  adjustRegionBoxes: (boxes: AdjustBox[]) => adjustRegionBoxes(boxes),

  gradingControl: (action: string, value?: unknown) => gradingEngine.control(action as ControlAction, value),
  getGradingStats: (): Promise<GradingStatsPayload> | GradingStatsPayload => gradingEngine.getStats(),
  getGradingHistory: () => gradingEngine.getGradingHistory(),
  getHistoryDetail: (sessionId: string, seq: number) => gradingEngine.getHistoryDetail(sessionId, seq),

  generateAnalysis: () => runAnalysis(),
  getSavedAnalysis: () => nativeFs.analysisLoad(configStore.get().activeStandardIndex ?? 0),
  queryLogs: (opts: { date?: string; sessionId?: string }) => logger.query(opts?.date, opts?.sessionId),
  listLogDates: () => logger.listDates(),

  generateStandard: (req: GenerateStandardRequest) => generateStandard(req),
  imageToMarkdown: (dataUrl: string) => imageToMarkdown(dataUrl),
  aiPolish: (text: string) => aiPolish(text),

  recognizeStudentAnswer: (dataUrl: string, seq: number) => recognizeStudentAnswer(dataUrl, seq),
  correctionAnalyze: (req: CorrectionAnalyzeRequest) => correctionAnalyze(req),
  correctionPolish: (text: string, record: { seq?: number }) => correctionPolish(text, record),
  closeCorrection: () => closeCorrection(),

  openRichText: (payload: RichTextInitPayload) => openRichTextEditor(payload),
  submitRichText: (markdown: string) => submitRichText(markdown),
  cancelRichText: () => cancelRichText(),
  captureScreen: (kind?: 'region' | 'full') =>
    kind === 'full' ? captureScreenFull() : captureScreenRegion(),

  calibrateAutomation: () => automation.calibrate(),
  getAutomationStatus: () => automation.getStatus()
}

/** 初始化业务逻辑宿主 */
export async function startCore(): Promise<void> {
  await configStore.init()
  logger.init()
  logger.info({ phase: 'app', detail: 'Tauri 版启动 v2.0.31' })
  await gradingEngine.initHistory()
  if (IS_TAURI) void nativePower.keepAwake(false).catch(() => undefined)
  await serveCore(handlers)
  gradingEngine.setEmitter((e) => {
    broadcastGradingEvent(e)
  })
  lanBalancer.start()
  void automation.init()
  void emit(EV.GradingStats, gradingEngine.getStats())
}

export type { AutoLocateResult, Rect, TestResult, LogEntry }
