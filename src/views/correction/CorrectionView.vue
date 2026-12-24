<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import api from '@/core/api'
import { genId } from '@/core/utils'
import MarkdownView from '@/components/MarkdownView.vue'
import HandIcon from '@/components/HandIcon.vue'
import type {
  CorrectionAnalysisSections,
  CorrectionInitPayload,
  QuestionRecord,
  RichTextResultPayload,
  ScoreConfig,
  SubQuestion
} from '@shared/types'
import '../../styles/correction.css'

type Step = 'feedback' | 'analysis' | 'review'
type StreamEvent = { kind: 'analyze' | 'polish'; delta: string }

const init = ref<CorrectionInitPayload | null>(null)
const step = ref<Step>('feedback')
const aiScores = ref<number[]>([])
const teacherScores = ref<number[]>([])
const teacherTotal = ref<number | null>(null)
const reasoning = ref('')
const reasonEdited = ref(false)
const reasonToken = ref('')
const studentAnswer = ref('')
const recognizingAnswer = ref(false)
const answerError = ref('')
const analyzing = ref(false)
const applying = ref(false)
const analyzeText = ref('')
const sections = ref<CorrectionAnalysisSections | null>(null)
const editReason = ref('')
const editRefAnswer = ref('')
const editRubric = ref('')
const sectionTab = ref<Record<string, 'preview' | 'edit'>>({ reason: 'preview', ref: 'preview', rubric: 'preview' })
const notice = ref('')

let streamHandler: ((e: StreamEvent) => void) | null = null
let answerToken = 0
let offStream: (() => void) | null = null
let offRichText: (() => void) | null = null

function round1(v: number): number { return Math.round(v * 10) / 10 }
function errMsg(err: unknown): string { return err instanceof Error ? err.message : String(err) }
function hasError(r: unknown): string | null {
  if (r && typeof r === 'object' && '__error' in (r as Record<string, unknown>)) {
    return String((r as { __error: string }).__error)
  }
  return null
}

// ---------------- 派生数据 ----------------
const record = computed<QuestionRecord | null>(() => init.value?.record ?? null)
const subs = computed<SubQuestion[]>(() => init.value?.subQuestions ?? [])
const scoreCfg = computed<ScoreConfig>(() => init.value?.scoreConfig ?? { total: 10, min: 0, max: 10, step: 1 })
const subScores = computed(() => record.value?.subScores ?? [])
const finalScore = computed(() => record.value?.finalScore)
const subSum = computed(() => round1(subScores.value.reduce((s, x) => s + (typeof x.finalScore === 'number' ? x.finalScore : 0), 0)))
const scoreFormula = computed(() => subScores.value.length
  ? `${subScores.value.map((s) => s.finalScore ?? 0).join('+')}=${subSum.value}分`
  : `${finalScore.value ?? '-'}分`)
const teacherSum = computed(() => round1(teacherScores.value.reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0)))
const scoresValid = computed(() => teacherTotal.value !== null && Number.isFinite(teacherTotal.value) && teacherScores.value.length > 0)
const stepIndex = computed(() => step.value === 'feedback' ? 0 : step.value === 'analysis' ? 1 : 2)

function limits(i: number): { min: number; max: number } {
  const s = subs.value[i]
  return s ? { min: s.minScore, max: s.maxScore } : { min: scoreCfg.value.min, max: scoreCfg.value.max }
}
function subLabel(i: number): string {
  const s = subs.value[i]
  return s?.name || `（${i + 1}）`
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 按小题名称把识别文本切成对应片段，便于逐题列出给分情况 */
function answerSections(answer: string, subQuestions: SubQuestion[]): string[] {
  const text = answer.trim()
  const names = subQuestions.map((s) => s.name.trim()).filter(Boolean)
  if (!text || !names.length) return subQuestions.map(() => text)
  const re = new RegExp(`(?:\\*\\*)?(?:${names.map(escapeRegExp).join('|')})(?:\\*\\*)?`, 'g')
  const marks: Array<{ start: number; end: number; index: number }> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const raw = m[0]
    const hit = names.findIndex((n) => raw.includes(n))
    if (hit >= 0) marks.push({ start: m.index, end: m.index + raw.length, index: hit })
  }
  if (!marks.length) return subQuestions.map(() => text)
  return subQuestions.map((_, i) => {
    const pos = marks.findIndex((x) => x.index === i)
    if (pos < 0) return ''
    const start = marks[pos].end
    const end = pos + 1 < marks.length ? marks[pos + 1].start : text.length
    return text.slice(start, end).trim()
  })
}

/** 结合答题识别内容生成详细评分理由：识别作答 + 各小题得分 + 原判定依据 */
function buildDetailedReasoning(data: CorrectionInitPayload, answer: string, scores?: number[]): string {
  const list = data.subQuestions
  const sections = answerSections(answer, list)
  const lines: string[] = ['### 给分明细', '']
  if (list.length) {
    const pickedScores = list.map((_, i) => scores?.[i] ?? data.record.subScores[i]?.finalScore ?? 0)
    list.forEach((sq, i) => {
      const sc = data.record.subScores[i]
      lines.push(`**${sq.name}**：${pickedScores[i]} / ${sq.maxScore} 分`)
      const picked = sections[i]
      if (picked) lines.push(`- 识别作答：${picked.replace(/\s+/g, ' ').slice(0, 200)}`)
      const why = sc?.reason?.trim()
      if (why) lines.push(`- 判定依据：${why}`)
      lines.push('')
    })
    const total = round1(pickedScores.reduce((s, v) => s + v, 0))
    lines.push(`合计：${pickedScores.join('+')}=${total}分`)
  } else {
    const why = data.record.reasoning?.trim()
    lines.push(`**本题**：${data.record.finalScore ?? '-'} / ${data.scoreConfig.max} 分`)
    if (why) lines.push(`- 判定依据：${why}`)
  }
  return lines.join('\n').trim()
}

/** 未纠错过、且教师未手动编辑理由时，自动同步详细理由 */
function fillDetailedReasoning(data: CorrectionInitPayload, answer: string, scores?: number[]): void {
  if (data.record.corrected || reasonEdited.value) return
  reasoning.value = buildDetailedReasoning(data, answer, scores)
}

function onSubInput(i: number, raw: string): void {
  const v = Number(raw)
  const { min, max } = limits(i)
  const next = teacherScores.value.slice()
  next[i] = Number.isFinite(v) ? round1(Math.min(max, Math.max(min, v))) : 0
  teacherScores.value = next
  teacherTotal.value = round1(next.reduce((s, x) => s + x, 0))
  if (init.value) fillDetailedReasoning(init.value, studentAnswer.value, next)
}

/** 点击评分理由预览区：打开独立富文本编辑窗口（与评分标准一致） */
function openReasonEditor(): void {
  const token = genId('rte')
  reasonToken.value = token
  void api.openRichText({
    token,
    title: '编辑 · 评分理由',
    value: reasoning.value,
    standardId: 'correction',
    placeholder: '评分理由（修改后将随分数一起提交并记入评阅历史）'
  })
}

/** 独立编辑窗口保存后回写理由；取消 / 直接关窗不改动内容 */
function onRichTextResult(r: RichTextResultPayload): void {
  if (!reasonToken.value || r.token !== reasonToken.value) return
  reasonToken.value = ''
  if (r.value !== null) {
    reasoning.value = r.value
    reasonEdited.value = true
  }
}

/** 识别答题卡中的学生作答；B/C 模式已有 OCR 文本时直接展示，A 模式按需调用识别 */
async function recognizeAnswer(data: CorrectionInitPayload): Promise<void> {
  const my = ++answerToken
  answerError.value = ''
  studentAnswer.value = data.record.ocrText ?? ''
  if (!data.captureDataUrl?.startsWith('data:image/')) return
  recognizingAnswer.value = true
  try {
    const res = await api.recognizeStudentAnswer(data.captureDataUrl, data.record.seq)
    const err = hasError(res)
    if (err) throw new Error(err)
    if (my !== answerToken) return
    if (res.ok && res.text?.trim()) studentAnswer.value = res.text
    else if (!studentAnswer.value.trim()) answerError.value = res.error || '未能识别学生作答'
  } catch (err) {
    if (my === answerToken) answerError.value = errMsg(err)
  } finally {
    if (my === answerToken) {
      recognizingAnswer.value = false
      fillDetailedReasoning(data, studentAnswer.value)
    }
  }
}

// ---------------- 三步流程 ----------------
async function goAnalyze(): Promise<void> {
  const r = record.value
  if (!r || !scoresValid.value || analyzing.value) return
  notice.value = ''
  step.value = 'analysis'
  analyzing.value = true
  analyzeText.value = ''
  let buf = ''
  streamHandler = (e) => {
    if (e.kind !== 'analyze') return
    buf += e.delta
    analyzeText.value = buf
  }
  try {
    const res = await api.correctionAnalyze({ record: r, teacherScores: teacherScores.value.slice(), reasoning: reasoning.value })
    const err = hasError(res)
    if (err) throw new Error(err)
    if (res.ok && res.sections) {
      sections.value = res.sections
      editReason.value = res.sections.reason
      editRefAnswer.value = res.sections.newReferenceAnswer
      editRubric.value = res.sections.newRubric
      step.value = 'review'
    } else {
      notice.value = res.error || 'AI 分析失败'
      step.value = 'feedback'
    }
  } catch (err) {
    notice.value = errMsg(err)
    step.value = 'feedback'
  } finally {
    streamHandler = null
    analyzing.value = false
  }
}

/** 应用纠错并关闭窗口；withUpdates 表示同步更新评分标准 */
async function applyCorrection(withUpdates: boolean): Promise<void> {
  if (!record.value || !scoresValid.value || applying.value) return
  applying.value = true
  notice.value = ''
  try {
    const updates = withUpdates
      ? {
        ...(editRefAnswer.value.trim() ? { referenceAnswer: editRefAnswer.value.trim() } : {}),
        ...(editRubric.value.trim() ? { rubric: editRubric.value.trim() } : {})
      }
      : undefined
    const res = await api.gradingControl('correctionApply', {
      scores: teacherScores.value.slice(),
      reasoning: reasoning.value,
      totalScoreOverride: teacherTotal.value ?? undefined,
      ...(updates && Object.keys(updates).length ? { standardUpdates: updates } : {})
    })
    const err = hasError(res)
    if (err) throw new Error(err)
    if (!res.ok) { notice.value = res.message || '应用失败'; return }
    setTimeout(() => api.closeCorrection(), 400)
  } catch (err) {
    notice.value = errMsg(err)
  } finally {
    applying.value = false
  }
}

/** 取消：解除状态机等待，再关闭窗口 */
async function cancel(): Promise<void> {
  if (applying.value) return
  applying.value = true
  try {
    const res = await api.gradingControl('reject')
    const err = hasError(res)
    if (err) throw new Error(err)
    if (!res.ok) { notice.value = res.message || '操作失败'; return }
  } catch (err) {
    notice.value = errMsg(err)
    return
  } finally {
    applying.value = false
  }
  api.closeCorrection()
}

function setSectionTab(key: string, tab: 'preview' | 'edit'): void {
  sectionTab.value = { ...sectionTab.value, [key]: tab }
}

onMounted(() => {
  api.onCorrectionInit((data) => {
    init.value = data
    step.value = 'feedback'
    analyzeText.value = ''
    sections.value = null
    notice.value = ''
    const list = data.subQuestions
    const base = list.length
      ? list.map((sq, i) => data.record.subScores[i]?.finalScore ?? sq.maxScore)
      : [data.record.finalScore ?? data.scoreConfig.max]
    aiScores.value = base.map((v) => round1(v))
    teacherScores.value = base.map((v) => round1(v))
    teacherTotal.value = round1(data.record.finalScore ?? data.scoreConfig.max)
    reasoning.value = data.record.reasoning ?? ''
    reasonEdited.value = false
    // 模式 A 无现成 OCR 文本：打开纠错窗口时自动识别学生作答
    if (!data.record.ocrText?.trim()) void recognizeAnswer(data)
    else {
      answerToken++
      studentAnswer.value = data.record.ocrText
      answerError.value = ''
      recognizingAnswer.value = false
      fillDetailedReasoning(data, studentAnswer.value)
    }
  })
  offStream = api.onCorrectionStream((e) => streamHandler?.(e))
  offRichText = api.onRichTextResult(onRichTextResult)
})

onUnmounted(() => {
  offStream?.()
  offRichText?.()
  streamHandler = null
})
</script>

<template>
  <div class="window corr-window">
    <div class="titlebar titlebar--drag" data-tauri-drag-region="deep">
      <span class="titlebar__title">✦ AI 纠错 · 第 {{ record?.seq ?? '-' }} 题<span v-if="init?.standardName"> · {{ init.standardName }}</span></span>
      <span class="titlebar__spacer"></span>
      <span class="muted small">试改模式 · 教师复核</span>
      <button class="icon-btn icon-btn--danger" title="关闭（稍后可在侧边栏重新打开）" @click="api.closeCorrection()"><HandIcon name="close" :size="15" /></button>
    </div>

    <div class="corr-steps">
      <span class="corr-step" :class="{ 'is-active': stepIndex === 0, 'is-done': stepIndex > 0 }">
        <span class="corr-step__no">1</span> 教师反馈
      </span>
      <span class="corr-step-sep"></span>
      <span class="corr-step" :class="{ 'is-active': stepIndex === 1, 'is-done': stepIndex > 1 }">
        <span class="corr-step__no">2</span> AI 分析<span v-if="analyzing">…</span>
      </span>
      <span class="corr-step-sep"></span>
      <span class="corr-step" :class="{ 'is-active': stepIndex === 2 }">
        <span class="corr-step__no">3</span> 审核确认
      </span>
      <span class="spacer"></span>
      <button v-if="step !== 'feedback'" class="btn btn--sm" @click="step = 'feedback'">← 返回修改</button>
    </div>

    <div class="scroll corr-body">
      <div v-if="!init || !record" class="empty">正在加载纠错数据…</div>

      <template v-else>
        <div v-if="notice" class="notice notice--danger" style="margin-bottom: 10px">{{ notice }}</div>

        <!-- ---------- 第一步：教师反馈 ---------- -->
        <div v-if="step === 'feedback'" class="corr-layout">
          <div class="corr-col corr-col--image">
            <div class="card corr-card corr-image-card">
              <div class="card__head"><span class="card__title">答题卡截图</span></div>
              <div class="corr-img-pane">
                <img v-if="init.captureDataUrl" :src="init.captureDataUrl" alt="学生答题卡" />
                <span v-else class="muted small">（无原图，可对照阅卷平台当前页面）</span>
              </div>
            </div>

          </div>

          <div class="corr-col">
            <div class="card corr-card corr-answer-card">
              <div class="card__head">
                <span class="card__title">答题识别</span>
                <button
                  class="btn btn--sm"
                  :disabled="recognizingAnswer || !init.captureDataUrl"
                  @click="recognizeAnswer(init)"
                >{{ recognizingAnswer ? '识别中…' : '重新识别' }}</button>
              </div>
              <div class="corr-answer-pane">
                <MarkdownView v-if="studentAnswer.trim()" :content="studentAnswer" />
                <span v-else-if="recognizingAnswer" class="muted small">正在识别学生作答…</span>
                <span v-else class="muted small">{{ answerError || '（无识别结果，可点击重新识别）' }}</span>
              </div>
            </div>

            <div class="card corr-card">
              <div class="card__head">
                <span class="card__title">教师反馈（分小题校正）</span>
                <span class="card__hint">保留一位小数 · 自动求和</span>
              </div>
              <div class="corr-feedback-grid">
                <div v-for="(v, i) in teacherScores" :key="i" class="corr-feedback-item">
                  <label class="label" :title="subLabel(i)">{{ subLabel(i) }}</label>
                  <div class="corr-input-wrap">
                    <input
                      class="input input--sm"
                      type="number"
                      step="0.1"
                      :min="limits(i).min"
                      :max="limits(i).max"
                      :value="v"
                      @input="(e) => onSubInput(i, (e.target as HTMLInputElement).value)"
                    />
                    <span class="suffix">分</span>
                  </div>
                </div>
              </div>
              <div class="corr-total-box">
                <span class="muted small">小题合计 {{ teacherSum }} 分 · AI 得分 {{ scoreFormula }}</span>
              </div>
            </div>

            <div class="card corr-card">
              <div class="card__head"><span class="card__title">评分理由</span><span class="card__hint">点击内容区打开编辑窗口</span></div>
              <div
                class="corr-reason-preview"
                role="button"
                tabindex="0"
                title="点击打开独立富文本编辑窗口"
                @click="openReasonEditor"
                @keyup.enter="openReasonEditor"
              >
                <MarkdownView v-if="reasoning.trim()" :content="reasoning" />
                <span v-else class="corr-reason-placeholder">点击此处编辑评分理由…</span>
              </div>
              <div class="corr-reason-actions">
                <span class="muted small">点击内容区编辑，AI 润色已集成到编辑窗口工具栏</span>
              </div>
            </div>

            <div class="corr-actions">
              <button class="btn btn--primary" :disabled="!scoresValid || applying" @click="applyCorrection(false)">确认提交</button>
              <button class="btn" :disabled="!scoresValid || applying || analyzing" @click="goAnalyze">下一步分析</button>
              <button class="btn btn--danger" :disabled="applying" @click="cancel">取消</button>
            </div>
          </div>
        </div>

        <!-- ---------- 第二步：AI 差异分析（流式） ---------- -->
        <div v-else-if="step === 'analysis'" class="card corr-card">
          <div class="card__head"><span class="card__title">AI 分析优化</span><span class="card__hint">正在对比 AI 评分与教师评分差异</span></div>
          <div v-if="analyzeText" class="corr-analysis">
            <MarkdownView :content="analyzeText" />
            <span v-if="analyzing" class="stream-cursor"></span>
          </div>
          <div v-else class="corr-waiting">
            <span class="muted">正在分析原因并生成优化建议…</span>
          </div>
        </div>

        <!-- ---------- 第三步：审核 AI 建议 ---------- -->
        <div v-else-if="step === 'review' && sections" class="corr-review">
          <div class="card corr-card">
            <div class="card__head"><span class="card__title">修改理由 — AI 对差异原因的分析</span></div>
            <div class="corr-section-tabs">
              <button class="tab" :class="{ 'tab--active': sectionTab.reason === 'preview' }" @click="setSectionTab('reason', 'preview')">预览</button>
              <button class="tab" :class="{ 'tab--active': sectionTab.reason === 'edit' }" @click="setSectionTab('reason', 'edit')">编辑</button>
            </div>
            <div class="corr-section-body">
              <MarkdownView v-if="sectionTab.reason === 'preview'" :content="editReason" />
              <textarea v-else v-model="editReason" class="textarea"></textarea>
            </div>
          </div>
          <div class="card corr-card">
            <div class="card__head">
              <span class="card__title">新参考答案</span>
              <span class="tag" :class="editRefAnswer ? 'tag--success' : ''">{{ editRefAnswer ? '有修改' : '无需修改' }}</span>
            </div>
            <div v-if="editRefAnswer">
              <div class="corr-section-tabs">
                <button class="tab" :class="{ 'tab--active': sectionTab.ref === 'preview' }" @click="setSectionTab('ref', 'preview')">预览</button>
                <button class="tab" :class="{ 'tab--active': sectionTab.ref === 'edit' }" @click="setSectionTab('ref', 'edit')">编辑</button>
              </div>
              <div class="corr-section-body">
                <MarkdownView v-if="sectionTab.ref === 'preview'" :content="editRefAnswer" />
                <textarea v-else v-model="editRefAnswer" class="textarea"></textarea>
              </div>
            </div>
            <div v-else class="muted small">AI 认为当前参考答案无需修改</div>
          </div>
          <div class="card corr-card">
            <div class="card__head">
              <span class="card__title">新评分标准</span>
              <span class="tag" :class="editRubric ? 'tag--success' : ''">{{ editRubric ? '有修改' : '无需修改' }}</span>
            </div>
            <div v-if="editRubric">
              <div class="corr-section-tabs">
                <button class="tab" :class="{ 'tab--active': sectionTab.rubric === 'preview' }" @click="setSectionTab('rubric', 'preview')">预览</button>
                <button class="tab" :class="{ 'tab--active': sectionTab.rubric === 'edit' }" @click="setSectionTab('rubric', 'edit')">编辑</button>
              </div>
              <div class="corr-section-body">
                <MarkdownView v-if="sectionTab.rubric === 'preview'" :content="editRubric" />
                <textarea v-else v-model="editRubric" class="textarea"></textarea>
              </div>
            </div>
            <div v-else class="muted small">AI 认为当前评分标准无需修改</div>
          </div>
          <div class="corr-actions">
            <button class="btn btn--primary" :disabled="applying" @click="applyCorrection(true)">确认更新并提交</button>
            <button class="btn" :disabled="applying" @click="applyCorrection(false)">仅提交分数（不更新标准）</button>
            <span class="muted small" style="align-self: center">确认更新后将写入当前评分标准，后续批改即生效</span>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
