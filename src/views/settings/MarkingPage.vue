<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import api from '@/core/api'
import MarkdownView from '@/components/MarkdownView.vue'
import { useConfig, unwrap, errMsg, genId } from '@/views/sidebar/useGrading'
import type {
  AdjustBox,
  AutoLocateResult,
  Rect,
  RegionKind,
  RichTextResultPayload,
  ScoreConfig,
  ScoringStandard
} from '@shared/types'

const props = defineProps<{ section?: string }>()
const { cfg, patch, reload } = useConfig()
const enabledSubs = computed(() => cfg.value.subQuestions.filter((s) => s.enabled))

// ---------------- 分区切换：评分标准（含分值）/ 答题区域 ----------------
const SECTIONS = [
  { key: 'standards', label: '评分标准' },
  { key: 'regions', label: '答题区域' }
] as const
type SectionKey = (typeof SECTIONS)[number]['key']
const activeSection = ref<SectionKey>(props.section === 'regions' ? 'regions' : 'standards')

function gotoSection(k: SectionKey): void {
  activeSection.value = k
}
watch(
  () => props.section,
  (s) => gotoSection(s === 'regions' || s === 'sub-questions' || s === 'subs-score' ? 'regions' : 'standards')
)
// ---------------- 通用工具 ----------------
function inputVal(e: Event): string {
  return (e.target as HTMLInputElement | HTMLSelectElement).value
}
function inputNum(e: Event): number {
  return Number((e.target as HTMLInputElement).value)
}
const note = ref('')
function flash(t: string): void {
  note.value = t
  setTimeout(() => {
    if (note.value === t) note.value = ''
  }, 4200)
}

// ================= 分值配置 =================
function saveScore(p: Partial<ScoreConfig>): void {
  const sc = cfg.value.scoreConfig
  // 最低分 / 最高分已从界面移除：范围固定为 0～总分
  const next: ScoreConfig = { ...sc, ...p, min: 0, max: Math.max(0, sc.total) }
  if (p.total !== undefined) next.max = Math.max(0, p.total)
  const payload: Record<string, unknown> = { scoreConfig: next }
  if (p.total !== undefined) {
    const enabled = cfg.value.subQuestions.filter((s) => s.enabled)
    if (enabled.length >= 2 && next.total > 0) {
      const perMax = Math.max(0.5, Math.round((next.total / enabled.length) * 2) / 2)
      const perStep = perMax % 1 === 0 ? 1 : 0.5
      payload.subQuestions = cfg.value.subQuestions.map((s) =>
        s.enabled ? { ...s, maxScore: perMax, step: perStep } : s
      )
    }
  }
  patch(payload)
}

// ================= 评分标准 =================
type FieldKey = 'questionStem' | 'referenceAnswer' | 'rubric'
const FIELDS: { key: FieldKey; label: string; placeholder: string }[] = [
  {
    key: 'questionStem',
    label: '题目题干',
    placeholder: '在此输入内容，或右键 / Ctrl+V 粘贴截图；支持表格与 LaTeX 公式…'
  },
  {
    key: 'referenceAnswer',
    label: '参考答案',
    placeholder: '在此输入内容，或右键 / Ctrl+V 粘贴截图；支持表格与 LaTeX 公式…'
  },
  {
    key: 'rubric',
    label: '评分标准',
    placeholder: '在此输入内容，或右键 / Ctrl+V 粘贴截图；支持表格与 LaTeX 公式…'
  }
]

function emptyStd(): ScoringStandard {
  return {
    id: genId('std'),
    name: '',
    subject: '',
    grade: '',
    questionType: '',
    questionStem: '',
    referenceAnswer: '',
    rubric: '',
    enabled: false
  }
}

const idx = ref(cfg.value.activeStandardIndex)
const stdDraft = ref<ScoringStandard>(emptyStd())
const aiBusy = ref(false)
const tokenRef = ref('')
const fieldRef = ref<FieldKey | null>(null)
const slotRef = ref(0)
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let offRichText: (() => void) | null = null

function loadSlot(): void {
  const s = cfg.value.scoringStandards[idx.value]
  stdDraft.value = s ? { ...s } : emptyStd()
}
watch(idx, loadSlot)

/** 更新当前套字段：立即刷新界面，350ms 防抖写入配置 */
function applyPatch(p: Partial<ScoringStandard>): void {
  const next = { ...stdDraft.value, ...p }
  stdDraft.value = next
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    const arr = cfg.value.scoringStandards.slice()
    arr[idx.value] = next
    patch({ scoringStandards: arr })
  }, 350)
}

function clearField(key: FieldKey): void {
  applyPatch({ [key]: '' } as Partial<ScoringStandard>)
}

const slotOptions = computed(() =>
  cfg.value.scoringStandards.map((s, i) => {
    const brief =
      s?.name?.trim() ||
      s?.questionStem?.trim().replace(/\s+/g, ' ').slice(0, 14) ||
      ''
    return {
      value: i,
      label: `第 ${i + 1} 套${brief ? ` · ${brief}${s && s.questionStem.trim().length > 14 ? '…' : ''}` : ' · 空'}${i === cfg.value.activeStandardIndex ? '（启用）' : ''}`
    }
  })
)

function selectSlot(i: number): void {
  idx.value = i
  if (i !== cfg.value.activeStandardIndex) patch({ activeStandardIndex: i })
}
function clearSlot(): void {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = null
  const arr = cfg.value.scoringStandards.slice()
  arr[idx.value] = null
  patch({ scoringStandards: arr })
  stdDraft.value = emptyStd()
  flash('已清空该套标准')
}

/** 点击字段内容区：在屏幕中央打开独立富文本编辑窗口 */
function openEditor(key: FieldKey): void {
  const def = FIELDS.find((f) => f.key === key)
  if (!def) return
  const token = genId('rte')
  tokenRef.value = token
  fieldRef.value = key
  slotRef.value = idx.value
  void api.openRichText({
    token,
    title: `编辑 · ${def.label}`,
    value: stdDraft.value[key],
    standardId: stdDraft.value.id,
    placeholder: def.placeholder
  })
}

/** 独立编辑窗口保存后回写字段；取消 / 直接关窗（value=null）不改动内容 */
function onRichTextResult(r: RichTextResultPayload): void {
  if (!tokenRef.value || r.token !== tokenRef.value) return
  tokenRef.value = ''
  const key = fieldRef.value
  fieldRef.value = null
  if (r.value === null || !key) return
  if (idx.value !== slotRef.value) {
    flash('编辑期间切换了评分标准套，本次修改未写入')
    return
  }
  applyPatch({ [key]: r.value } as Partial<ScoringStandard>)
  flash(`已保存「${FIELDS.find((f) => f.key === key)?.label ?? '字段'}」`)
}

/** AI 生成评分标准：依据本套题干与参考答案，结果写入评分标准字段 */
async function runAiGenerate(): Promise<void> {
  if (!stdDraft.value.questionStem.trim() && !stdDraft.value.referenceAnswer.trim()) {
    flash('请先填写题目题干或参考答案，再生成评分标准')
    return
  }
  aiBusy.value = true
  try {
    const text = unwrap(
      await api.generateStandard({
        totalScore: cfg.value.scoreConfig.total,
        questionStem: stdDraft.value.questionStem,
        referenceAnswer: stdDraft.value.referenceAnswer
      })
    )
    const md = text?.trim()
    if (!md) throw new Error('模型未返回内容')
    applyPatch({ rubric: md })
    flash('已生成评分标准并写入「评分标准」字段')
  } catch (err) {
    flash(`生成失败：${errMsg(err)}`)
  } finally {
    aiBusy.value = false
  }
}
function onAiClick(): void {
  if (stdDraft.value.rubric.trim()) {
    if (window.confirm('评分标准已有内容，AI 生成结果将覆盖当前评分标准，是否继续？')) void runAiGenerate()
  } else {
    void runAiGenerate()
  }
}

// ================= 答题区域 =================
const REGION_DEFS: { kind: RegionKind; id: string; label: string; how: string; desc: string }[] = [
  {
    kind: 'answer',
    id: 'answer',
    label: '答题区域',
    how: '矩形框选',
    desc: '批改时截取该区域提交 AI 识别评分，建议框住完整作答。'
  },
  {
    kind: 'submit',
    id: 'submit',
    label: '提交按钮',
    how: '单点点击',
    desc: '填分后自动点击提交并翻页。'
  }
]

const marking = ref<string | null>(null)
const shot = ref<{ label: string; dataUrl: string } | null>(null)

async function mark(def: { kind: RegionKind; id: string; label: string }): Promise<void> {
  marking.value = def.id
  try {
    const r = unwrap(await api.markRegion({ kind: def.kind, id: def.id, label: def.label }))
    reload()
    if (r) flash(`已标记「${def.label}」`)
    else flash('已取消标记')
  } catch (err) {
    flash(errMsg(err))
  } finally {
    marking.value = null
  }
}

async function testCapture(id: string): Promise<void> {
  try {
    const r = unwrap(await api.testRegionCapture(id))
    if (r.ok && r.dataUrl) shot.value = { label: id, dataUrl: r.dataUrl }
    else flash(r.error ?? '截屏失败')
  } catch (err) {
    flash(errMsg(err))
  }
}

function regionOf(id: string) {
  return cfg.value.regions[id] ?? null
}

// ---------- AI 一键定位 ----------
const locating = ref(false)
const locateResult = ref<AutoLocateResult | null>(null)

interface OverlayBox {
  label: string
  style: Record<string, string>
}
/** 预览图内识别框：按 imgW / imgH 缩放为百分比叠加 */
const overlayBoxes = computed<OverlayBox[]>(() => {
  const r = locateResult.value
  if (!r) return []
  const W = r.imgW || 1
  const H = r.imgH || 1
  const mk = (rect: Rect, label: string, color: string): OverlayBox => ({
    label,
    style: {
      left: `${(rect.x / W) * 100}%`,
      top: `${(rect.y / H) * 100}%`,
      width: `${(rect.w / W) * 100}%`,
      height: `${(rect.h / H) * 100}%`,
      borderColor: color,
      color
    }
  })
  const out: OverlayBox[] = []
  if (r.boxes?.answer) out.push(mk(r.boxes.answer, '答题区域', '#2563eb'))
  if (r.boxes?.score) out.push(mk(r.boxes.score, '分值框', '#16a34a'))
  if (r.boxes?.submit) out.push(mk(r.boxes.submit, '提交按钮', '#d97706'))
  ;(r.subBoxes ?? []).forEach((b, i) => out.push(mk(b, `小题${i + 1}`, '#7c3aed')))
  return out
})

async function runLocate(): Promise<void> {
  locating.value = true
  try {
    const r = unwrap(await api.autoLocateRegions())
    if (!r.ok || !r.regions) {
      flash(r.error ?? '一键定位失败，请重试或改用手动标记')
      return
    }
    locateResult.value = r
    flash(r.note ?? '识别完成，请查看预览并点击「确认并应用」')
  } catch (err) {
    flash(errMsg(err))
  } finally {
    locating.value = false
  }
}

/** 确认：在屏幕上显示定位框供拖动调整，再合并应用全局 rect */
async function confirmLocate(): Promise<void> {
  const r = locateResult.value
  if (!r?.regions) return
  const adjustBoxes: AdjustBox[] = Object.values(r.regions).map((v) => ({
    key: v.id,
    label: v.label,
    rect: v.rect
  }))
  try {
    const adjusted = unwrap(await api.adjustRegionBoxes(adjustBoxes))
    if (!adjusted) {
      flash('已取消，未保存定位结果')
      return
    }
    const regions = { ...r.regions }
    for (const [k, rect] of Object.entries(adjusted)) {
      if (regions[k]) regions[k] = { ...regions[k], rect }
    }
    applyAutoLocate({ ...r, regions })
    locateResult.value = null
  } catch (err) {
    flash(errMsg(err))
  }
}

/** 照抄 Regions.tsx 的 apply 语义：dropScore / 旧 sub:* 清理 / subQuestions 整体替换 */
function applyAutoLocate(res: AutoLocateResult): void {
  if (!res.regions) return
  const src = res.regions
  const regions = { ...cfg.value.regions }
  // 分小题场景：平台提交小题分后自动累计总分，移除整题总分框
  if (res.dropScore) delete regions.score
  // 清理未被新小题引用的旧 sub:* 区域，避免残留旧坐标干扰
  if (res.subQuestions) {
    const refIds = new Set(
      res.subQuestions.map((s) => s.scoreBoxId).filter((v): v is string => !!v)
    )
    for (const k of Object.keys(regions)) {
      if (k.startsWith('sub:') && !refIds.has(k)) delete regions[k]
    }
  }
  const applied: string[] = []
  for (const v of Object.values(src)) {
    if (v) {
      regions[v.id] = v
      applied.push(v.label)
    }
  }
  const p: Record<string, unknown> = { regions }
  if (res.subQuestions) p.subQuestions = res.subQuestions
  patch(p)
  const subInfo = res.subBound
    ? `；已自动创建 ${res.subBound} 个小题（每题满分 = 总分值 ÷ 题数，可在「分值配置」调整）`
    : ''
  const dropInfo = res.dropScore ? '；小题分值提交后平台自动累计总分，无需整题总分框' : ''
  flash(`已保存：${applied.join('、')}${subInfo}${dropInfo}`)
  if (res.missing?.length) flash(`未识别：${res.missing.join('、')}，请在下方对应卡片手动标记`)
}

// ================= 分值输入框：首次整题，继续标记转为小题 1/2/3… =================
async function markScore(): Promise<void> {
  marking.value = 'score'
  try {
    const enabled = cfg.value.subQuestions.filter((s) => s.enabled)
    // 首次标记且无小题：作为整题分值框
    if (!enabled.length && !cfg.value.regions.score) {
      const r = unwrap(await api.markRegion({ kind: 'score', id: 'score', label: '分值输入框' }))
      reload()
      if (r) flash('已标记整题分值框；如需分小题，请继续标记小题 1/2/3… 各分值框')
      else flash('已取消标记')
      return
    }

    let regions = { ...cfg.value.regions }
    let subs = cfg.value.subQuestions.map((s) => ({ ...s }))
    // 整题分值框 → 转为小题1，本次标记小题2
    if (!subs.some((s) => s.enabled) && regions.score) {
      const id1 = genId('sub')
      const regionId1 = `sub:${id1}`
      regions[regionId1] = { ...regions.score, id: regionId1, label: '小题1 分值框' }
      delete regions.score
      subs.push({
        id: id1,
        name: '小题1',
        enabled: true,
        scoreBoxId: regionId1,
        maxScore: 0,
        minScore: 0,
        step: 1,
        rulesPrompt: ''
      })
    }
    const nextIdx = subs.filter((s) => s.enabled).length + 1
    const id = genId('sub')
    const regionId = `sub:${id}`
    const r = unwrap(
      await api.markRegion({ kind: 'score', id: regionId, label: `小题${nextIdx} 分值框` })
    )
    if (!r) {
      flash('已取消标记')
      return
    }
    regions[regionId] = r
    subs.push({
      id,
      name: `小题${nextIdx}`,
      enabled: true,
      scoreBoxId: regionId,
      maxScore: 0,
      minScore: 0,
      step: 1,
      rulesPrompt: ''
    })
    const n = subs.filter((s) => s.enabled).length
    const perMax =
      cfg.value.scoreConfig.total > 0
        ? Math.max(0.5, Math.round((cfg.value.scoreConfig.total / n) * 2) / 2)
        : 1.5
    const perStep = cfg.value.scoreConfig.step > 0 ? cfg.value.scoreConfig.step : 1
    subs = subs.map((s) => (s.enabled ? { ...s, maxScore: perMax, step: perStep } : s))
    patch({ regions, subQuestions: subs })
    reload()
    flash(`已标记小题${nextIdx} 分值框（共 ${n} 个小题，每题 ${perMax} 分）`)
  } catch (err) {
    flash(errMsg(err))
  } finally {
    marking.value = null
  }
}

function clearScore(): void {
  const regions = { ...cfg.value.regions }
  delete regions.score
  for (const k of Object.keys(regions)) {
    if (k.startsWith('sub:')) delete regions[k]
  }
  patch({ regions, subQuestions: [] })
  flash('已清除全部分值标记，可重新标记')
}

function setSubMaxScore(id: string, v: number): void {
  if (!Number.isFinite(v) || v <= 0) return
  patch({
    subQuestions: cfg.value.subQuestions.map((s) => (s.id === id ? { ...s, maxScore: v } : s))
  })
}

// ---------------- 生命周期 ----------------
onMounted(() => {
  loadSlot()
  offRichText = api.onRichTextResult(onRichTextResult)
})
onUnmounted(() => {
  offRichText?.()
  offRichText = null
  if (debounceTimer) clearTimeout(debounceTimer)
})
</script>

<template>
  <div class="marking-page">
    <div v-if="note" class="notice small" style="margin-bottom: 10px">{{ note }}</div>

    <!-- 与原项目一致：顶部只保留「评分标准 / 答题区域」两个切换按钮 -->
    <div class="section-nav">
      <button
        v-for="s in SECTIONS"
        :key="s.key"
        class="btn btn--sm"
        :class="{ 'btn--primary': activeSection === s.key }"
        @click="gotoSection(s.key)"
      >{{ s.label }}</button>
    </div>

    <!-- ============ 分值配置（评分标准分区内） ============ -->
    <section v-show="activeSection === 'standards'" id="mark-sec-score" class="section-anchor card card--flat">
      <div class="card__head"><span class="card__title">分值配置</span></div>
      <p class="muted small">总分值与打分步长；打分范围固定为 0～总分，AI 给分自动对齐步长。</p>
      <div class="grid grid--2" style="margin-top: 10px">
        <div class="field">
          <label class="label">总分值</label>
          <input
            class="input"
            type="number"
            min="0.5"
            max="1000"
            step="0.5"
            :value="cfg.scoreConfig.total"
            @change="saveScore({ total: inputNum($event) || 0 })"
          />
        </div>
        <div class="field">
          <label class="label">打分步长（精度）</label>
          <input
            class="input"
            type="number"
            min="0"
            max="10"
            step="0.5"
            :value="cfg.scoreConfig.step"
            @change="saveScore({ step: Math.abs(inputNum($event)) || 1 })"
          />
        </div>
      </div>
    </section>

    <!-- ============ 评分标准 ============ -->
    <section v-show="activeSection === 'standards'" id="mark-sec-standards" class="section-anchor card card--flat" style="margin-top: 12px">
      <div class="card__head"><span class="card__title">评分标准管理</span></div>
      <p class="muted small">按「题目题干 → 参考答案 → 评分标准」填写，点击内容区即可编辑；最多 10 套。</p>

      <div class="row standard-slot-row" style="margin-top: 10px">
        <select class="select standard-slot-select" :value="idx" @change="selectSlot(inputNum($event))">
          <option v-for="o in slotOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
        <button class="btn btn--sm btn--danger" @click="clearSlot">清空该套</button>
      </div>

      <div class="field" style="margin-top: 10px">
        <label class="label">名称（便于识别与预设匹配）</label>
        <input
          class="input"
          placeholder="例：解三角形大题标准方案"
          :value="stdDraft.name"
          @change="applyPatch({ name: inputVal($event) })"
        />
      </div>

      <div v-for="f in FIELDS" :key="f.key" class="card card--flat std-field-card">
        <div class="card__head">
          <span class="card__title">{{ f.label }}</span>
          <span class="spacer"></span>
          <button
            v-if="f.key === 'rubric'"
            class="btn btn--sm"
            :disabled="aiBusy"
            @click="onAiClick"
          >{{ aiBusy ? '生成中…' : 'AI 生成' }}</button>
          <button
            v-if="stdDraft[f.key].trim()"
            class="btn btn--sm btn--danger"
            @click="clearField(f.key)"
          >清空</button>
        </div>
        <div
          class="std-field-preview"
          role="button"
          tabindex="0"
          title="点击打开独立富文本编辑窗口"
          @click="openEditor(f.key)"
          @keyup.enter="openEditor(f.key)"
        >
          <MarkdownView v-if="stdDraft[f.key].trim()" :content="stdDraft[f.key]" />
          <span v-else class="std-field-placeholder">点击此处编辑{{ f.label }}…</span>
        </div>
      </div>
    </section>

    <!-- ============ 答题区域 ============ -->
    <section v-show="activeSection === 'regions'" id="mark-sec-regions" class="section-anchor card card--flat" style="margin-top: 12px">
      <div class="card__head"><span class="card__title">答题区域标记</span></div>
      <p class="muted small">
        标记答题区域、分值框与提交按钮，批改时自动「截题 → 评分 → 填分 → 提交」；全屏遮罩中 ESC 取消。
      </p>
      <div class="notice small" style="margin-top: 10px">标记前将阅卷系统窗口调到实际批改位置；移动/缩放窗口后需重新标记。</div>

      <!-- AI 一键定位 -->
      <div class="card card--flat" style="margin-top: 10px">
        <button class="btn btn--primary btn--block" :disabled="locating" @click="runLocate">
          {{ locating ? '正在截屏识别（约 5–30 秒）…' : 'AI 一键定位' }}
        </button>

        <div v-if="locateResult" class="stack" style="margin-top: 10px">
          <div class="row row--wrap">
            <span class="tag tag--primary">识别结果预览</span>
            <span class="muted small">
              {{ locateResult.imgW }}×{{ locateResult.imgH }}
              <template v-if="locateResult.subBound"> · 绑定 {{ locateResult.subBound }} 个小题</template>
            </span>
            <span class="spacer"></span>
            <button class="btn btn--sm" @click="locateResult = null">取消</button>
            <button class="btn btn--sm btn--primary" @click="confirmLocate">确认并应用</button>
          </div>
          <div v-if="locateResult.dataUrl" class="locate-preview">
            <img :src="locateResult.dataUrl" alt="一键定位预览" />
            <div
              v-for="(b, i) in overlayBoxes"
              :key="i"
              class="locate-box"
              :style="b.style"
            >{{ b.label }}</div>
          </div>
          <div v-if="locateResult.missing?.length" class="notice notice--warn small">
            未识别：{{ locateResult.missing.join('、') }}，请在下方对应卡片手动标记
          </div>
          <div class="muted small">点「确认并应用」后可在屏幕上微调定位框；识别框按预览图尺寸缩放叠加。</div>
        </div>
      </div>

      <!-- 三个区域卡片 -->
      <div v-for="def in REGION_DEFS" :key="def.id" class="card card--flat region-card">
        <div class="card__head">
          <span class="card__title">{{ def.label }}</span>
          <span class="tag">{{ def.how }}</span>
          <span class="tag" :class="regionOf(def.id) ? 'tag--success' : 'tag--danger'">
            {{ regionOf(def.id) ? '已标记' : '未标记' }}
          </span>
        </div>
        <p class="muted small">{{ def.desc }}</p>
        <div v-if="regionOf(def.id)" class="grid grid--2 small muted" style="margin-top: 8px">
          <span>位置：({{ Math.round(regionOf(def.id)?.rect.x ?? 0) }}, {{ Math.round(regionOf(def.id)?.rect.y ?? 0) }})</span>
          <span>尺寸：{{ Math.round(regionOf(def.id)?.rect.w ?? 0) }} × {{ Math.round(regionOf(def.id)?.rect.h ?? 0) }}</span>
          <span>屏幕缩放：{{ regionOf(def.id)?.scaleAtMark ?? '-' }}x</span>
          <span>显示器：#{{ regionOf(def.id)?.displayId ?? '-' }}</span>
        </div>
        <div class="row row--wrap" style="margin-top: 10px">
          <button class="btn btn--sm btn--primary" :disabled="marking === def.id" @click="mark(def)">
            {{ marking === def.id ? '标记中…' : regionOf(def.id) ? '重新标记' : '开始标记' }}
          </button>
          <button class="btn btn--sm" :disabled="!regionOf(def.id)" @click="testCapture(def.id)">测试截图</button>
        </div>
      </div>

      <!-- 分值输入框：多次标记按顺序作为小题 1/2/3… -->
      <div class="card card--flat region-card" style="margin-top: 10px">
        <div class="card__head">
          <span class="card__title">分值输入框</span>
          <span class="tag">单点点击 · 可多次</span>
          <span
            class="tag"
            :class="enabledSubs.length || cfg.regions.score ? 'tag--success' : 'tag--danger'"
          >
            {{ enabledSubs.length ? `已标记 ${enabledSubs.length} 个小题分值框` : cfg.regions.score ? '已标记（整题）' : '未标记' }}
          </span>
        </div>
        <p class="muted small">
          首次标记为整题分值框；继续标记按顺序作为小题 1/2/3… 的分值框，满分自动均分，可按卷面实际分值调整。
        </p>
        <div v-if="enabledSubs.length" class="stack" style="margin-top: 10px">
          <div v-for="s in enabledSubs" :key="s.id" class="row row--wrap small">
            <span class="muted" style="flex: 1">{{ s.name }}</span>
            <input
              class="input"
              style="width: 150px"
              type="number"
              min="0.5"
              max="999"
              step="0.5"
              :value="s.maxScore"
              @change="setSubMaxScore(s.id, inputNum($event))"
            />
            <span class="muted">分（满分）</span>
          </div>
        </div>
        <div class="row row--wrap" style="margin-top: 10px">
          <button class="btn btn--sm btn--primary" :disabled="marking === 'score'" @click="markScore">
            {{ marking === 'score' ? '标记中…' : enabledSubs.length ? `标记小题${enabledSubs.length + 1} 分值框` : cfg.regions.score ? '继续标记（转为分小题）' : '开始标记' }}
          </button>
          <button
            class="btn btn--sm btn--danger"
            :disabled="!cfg.regions.score && !enabledSubs.length"
            @click="clearScore"
          >清除</button>
        </div>
      </div>

      <!-- 测试截图预览 -->
      <div v-if="shot" class="card card--flat" style="margin-top: 10px">
        <div class="card__head">
          <span class="card__title">「{{ shot.label }}」截屏测试</span>
          <span class="spacer"></span>
          <button class="btn btn--sm" @click="shot = null">关闭</button>
        </div>
        <img class="region-shot" :src="shot.dataUrl" alt="区域截屏" />
        <p class="muted small" style="margin-top: 8px">确认截屏内容完整清晰，异常时请重新标记。</p>
      </div>
    </section>

  </div>
</template>
