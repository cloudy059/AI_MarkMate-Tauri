<script setup lang="ts">
import './../../styles/sidebar.css'
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { listen, nativeWindows, IS_TAURI, type UnlistenFn } from '@/core/bridge'
import api from '@/core/api'
import { startCore } from '@/core/handlers'
import type { WorkflowConfig } from '@shared/types'
import SettingsView from '@/views/settings/SettingsView.vue'
import HandIcon from '@/components/HandIcon.vue'
import { THEMES, applyTheme, type ThemeId } from '@/core/theme'
import {
  DEFAULT_SETTINGS_PAGE,
  ensureSettingsPage,
  normalizeSettingsPage
} from '@/views/settings/pageMap'
import {
  useConfig,
  useGrading,
  STATE_INFO,
  GRADING_MODE_DESC,
  MODE_LABEL,
  GRADING_MODE_LABEL,
  unwrap,
  errMsg,
  shouldStartCore
} from './useGrading'

// 主界面：startCore 内部已完成 configStore.init，跳过重复 init
const { cfg, patch, reload } = useConfig(false)
const {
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
} = useGrading()

// ---------------- 视图切换 ----------------
const showSettings = ref(false)
const page = ref<string>(DEFAULT_SETTINGS_PAGE)

function openSettingsPage(p: string): void {
  showSettings.value = true
  page.value = ensureSettingsPage(normalizeSettingsPage(p || DEFAULT_SETTINGS_PAGE))
}
function exitSettings(): void {
  showSettings.value = false
  page.value = DEFAULT_SETTINGS_PAGE
}

// ---------------- 折叠状态（跨会话记忆） ----------------
const setupCollapsed = ref(localStorage.getItem('setup-collapsed') === '1')
function toggleSetup(): void {
  setupCollapsed.value = !setupCollapsed.value
  localStorage.setItem('setup-collapsed', setupCollapsed.value ? '1' : '0')
}

// ---------------- 派生状态 ----------------
const info = computed(() => STATE_INFO[state.value] ?? STATE_INFO.idle)
const running = computed(() => state.value !== 'idle')
const paused = computed(() => state.value.startsWith('paused'))
const wf = computed(() => cfg.value.workflow)
const gradingMode = computed(() => wf.value?.gradingMode ?? 'trial')
const scoreCfg = computed(() => cfg.value.scoreConfig)
const enabledSubs = computed(() => cfg.value.subQuestions.filter((s) => s.enabled))
const autoStatus = ref<{ impl: string; ok: boolean; message: string } | null>(null)

// 简约模式：仅显示状态卡片与开始/暂停/停止按钮；开关放标题栏，随时可切回
const simpleMode = computed(() => cfg.value.settings.simpleMode === true)
function toggleSimpleMode(): void {
  const next = !simpleMode.value
  patch({ settings: { simpleMode: next } })
  // 窗口高度随模式联动：简约模式收缩、完整模式恢复（宽度与位置不变）
  if (IS_TAURI) void nativeWindows.setSidebarMode(next)
}

// 界面主题：标题栏按钮切换，配置落盘并广播到所有窗口
const themeOpen = ref(false)
const currentTheme = computed<ThemeId>(() => cfg.value.settings.theme)
const currentThemeMeta = computed(() => THEMES.find((t) => t.id === currentTheme.value) ?? THEMES[0])
function chooseTheme(id: ThemeId): void {
  themeOpen.value = false
  patch({ settings: { theme: id } })
  applyTheme(id)
}
function closeThemePopover(): void { themeOpen.value = false }

function saveWf(p: Partial<WorkflowConfig>): void {
  if (!wf.value) return
  patch({ workflow: { ...wf.value, ...p } })
}

/** 模板内读取数字输入（避免在模板表达式里写 TS 类型断言） */
function inputNum(e: Event): number {
  return Number((e.target as HTMLInputElement).value)
}

const gradingModes: { v: WorkflowConfig['gradingMode']; l: string }[] = [
  { v: 'trial', l: '试改' },
  { v: 'unattended', l: '无人值守' },
  { v: 'double', l: '双评' }
]

// ---------------- 控制 / 人工兜底 ----------------
const manualScore = ref('')
const arbScore = ref<number | null>(null)
const arbBias = reactive({ A: 0, B: 0 })

watch(arbitrate, (a) => {
  const rec = a?.record
  if (rec && typeof rec.scoreA === 'number' && typeof rec.scoreB === 'number') {
    const lead = arbBias.A >= arbBias.B + 2 ? 'A' : arbBias.B >= arbBias.A + 2 ? 'B' : null
    const suggest = lead === 'A' ? rec.scoreA : lead === 'B' ? rec.scoreB : (rec.scoreA + rec.scoreB) / 2
    arbScore.value = Number(suggest.toFixed(2))
  } else {
    arbScore.value = null
  }
})

function onArbInput(e: Event): void {
  const v = (e.target as HTMLInputElement).value
  arbScore.value = v === '' ? null : Number(v)
}

function applyArbiter(): void {
  const rec = arbitrate.value?.record
  if (typeof arbScore.value === 'number' && rec && typeof rec.scoreA === 'number' && typeof rec.scoreB === 'number') {
    const dA = Math.abs(arbScore.value - rec.scoreA)
    const dB = Math.abs(arbScore.value - rec.scoreB)
    if (dA < dB) arbBias.A += 1
    else if (dB < dA) arbBias.B += 1
  }
  void control('arbiterApply', arbScore.value)
}

function parseManualScores(): number[] | null {
  const parts = manualScore.value
    .split(/[,，\s]+/)
    .filter(Boolean)
    .map(Number)
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null
  if (enabledSubs.value.length > 0) return parts.length === enabledSubs.value.length ? parts : null
  return parts.length === 1 ? parts : null
}
function submitManualScore(): void {
  const parts = parseManualScores()
  if (!parts) return
  void control('manualScore', parts)
  manualScore.value = ''
}

async function doStart(): Promise<void> {
  await control('start')
}

// ---------------- 答题报告 ----------------
function doAnalysis(): void {
  void nativeWindows.open({
    label: 'analysis',
    route: '/analysis',
    title: '答题报告',
    width: 980,
    height: 700,
    minWidth: 720,
    minHeight: 520,
    alwaysOnTop: true,
    center: true,
    decorations: false
  })
}

// ---------------- 阅卷历史 ----------------
function openHistory(): void {
  void nativeWindows.open({
    label: 'history',
    route: '/history',
    title: '阅卷历史',
    width: 900,
    height: 620,
    minWidth: 640,
    minHeight: 420,
    alwaysOnTop: true,
    center: true,
    decorations: false
  })
}

// ---------------- 标题栏 ----------------
function hideSidebar(): void {
  api.toggleSidebar()
}
function quit(): void {
  api.quitApp()
}

// ---------------- 生命周期：启动业务宿主 + 事件订阅 ----------------
const unlisteners: UnlistenFn[] = []
// Rust「打开设置」→ 切到设置视图并定位到对应页（尽早注册，避免启动导航丢失）
const offNavigate = api.onNavigate((p) => openSettingsPage(p || DEFAULT_SETTINGS_PAGE))

onMounted(async () => {
  // 业务逻辑宿主在侧边栏窗口常驻：startCore 只调用一次（内部含 configStore.init）
  if (shouldStartCore()) await startCore()
  reload()
  // 宿主就绪后再拉取初始统计（避免 RPC 无响应）
  await refreshStats()

  try {
    autoStatus.value = await api.getAutomationStatus()
  } catch {
    /* 忽略 */
  }

  document.addEventListener('click', closeThemePopover)

  try {
    const unTray = await listen<{ action: 'start' | 'stop' }>('tray:grading', (e) => {
      void control(e.payload.action)
    })
    unlisteners.push(unTray)
  } catch {
    /* 非 Tauri 环境忽略 */
  }
  try {
    const unAuto = await listen<{ impl: string; ok: boolean; message: string }>('automation:status', (e) => {
      autoStatus.value = e.payload
    })
    unlisteners.push(unAuto)
  } catch {
    /* 非 Tauri 环境忽略 */
  }
})

onUnmounted(() => {
  document.removeEventListener('click', closeThemePopover)
  offNavigate()
  for (const u of unlisteners) u()
  unlisteners.length = 0
})
</script>

<template>
  <div class="window window--glass sidebar-root">
    <!-- 无边框拖拽标题栏：deep 让标题文字也可拖动；按钮仍可正常点击 -->
    <div class="titlebar" data-tauri-drag-region="deep">
      <div class="titlebar__drag">
        <span class="titlebar__title"><HandIcon name="sparkle" :size="15" /> AI阅卷助手</span>
      </div>
      <div class="titlebar__spacer"></div>
      <button
        v-if="showSettings"
        class="icon-btn"
        title="返回批改控制台"
        @click="exitSettings"
      ><HandIcon name="home" :size="15" /></button>
      <button
        v-if="!showSettings"
        class="icon-btn"
        :title="simpleMode ? '切换为完整模式' : '切换为简约模式'"
        @click="toggleSimpleMode"
      ><HandIcon :name="simpleMode ? 'grid' : 'list'" :size="15" /></button>
      <div v-if="!showSettings" class="theme-picker" @click.stop>
        <button
          class="icon-btn"
          :title="`界面主题：${currentThemeMeta.name}（点击切换）`"
          @click="themeOpen = !themeOpen"
        ><HandIcon name="palette" :size="15" /></button>
        <div v-if="themeOpen" class="theme-popover">
          <div class="theme-popover__head">界面主题</div>
          <button
            v-for="t in THEMES"
            :key="t.id"
            class="theme-option"
            :class="{ 'theme-option--active': currentTheme === t.id }"
            @click="chooseTheme(t.id)"
          >
            <span class="theme-option__dots">
              <i :style="{ background: t.swatches[0] }"></i>
              <i :style="{ background: t.swatches[1] }"></i>
              <i :style="{ background: t.swatches[2] }"></i>
            </span>
            <span class="theme-option__text">
              <strong>{{ t.name }}</strong>
              <small>{{ t.desc }}</small>
            </span>
            <span v-if="currentTheme === t.id" class="theme-option__check">✓</span>
          </button>
        </div>
      </div>
      <button class="icon-btn" title="隐藏侧边栏（快捷键呼出）" @click="hideSidebar"><HandIcon name="minus" :size="15" /></button>
      <button class="icon-btn icon-btn--danger" title="退出应用" @click="quit"><HandIcon name="close" :size="15" /></button>
    </div>

    <!-- 轻提示 -->
    <div v-if="notice" class="toast" :class="`toast--${notice.type}`">{{ notice.text }}</div>

    <!-- 设置视图（同窗口切换，不做路由跳转） -->
    <SettingsView
      v-if="showSettings"
      :page="page"
      @exit="exitSettings"
      @navigate="openSettingsPage"
    />

    <!-- 主页：批改控制台 -->
    <div v-else class="scroll scroll--tight">
      <div class="stack">
        <!-- 状态卡片 -->
        <div class="card card--flat status-card">
          <div class="card__head">
            <span class="tag" :class="info.tag">{{ info.label }}</span>
            <span class="muted small">
              模式：{{ GRADING_MODE_LABEL[gradingMode] }} · {{ MODE_LABEL[wf?.mode ?? 'A'] }}
            </span>
          </div>
          <div v-if="message" class="small" :class="{ 'msg--paused': paused }">{{ message }}</div>
          <div v-if="state === 'awaiting_submit' && countdown > 0" class="countdown-line">
            <span class="countdown-num">{{ countdown }}</span> 秒后自动提交
          </div>
          <div v-else-if="!message" class="muted small">状态说明将在此显示，倒计时开始后以蓝色数字提示。</div>
        </div>

        <!-- 前期设置入口 -->
        <div v-if="!simpleMode" class="card card--flat">
          <div class="card__head card__head--toggle" @click="toggleSetup">
            <span class="card__title">{{ setupCollapsed ? '▸' : '▾' }} 前期设置</span>
            <span class="card__hint">直达各设置分区</span>
          </div>
          <div v-if="!setupCollapsed" class="grid grid--2 setup-links">
            <button class="btn" @click="openSettingsPage('models:providers')"><HandIcon name="cloud" :size="15" /> AI 服务商</button>
            <button class="btn" @click="openSettingsPage('models:workflow')"><HandIcon name="gear" :size="15" /> 模型与规则</button>
            <button class="btn" @click="openSettingsPage('marking:standards')"><HandIcon name="list" :size="15" /> 评分标准</button>
            <button class="btn" @click="openSettingsPage('marking:regions')"><HandIcon name="grid" :size="15" /> 答题区域</button>
          </div>
        </div>

        <!-- 批改模式 -->
        <div v-if="wf && !simpleMode" class="card card--flat">
          <div class="card__head">
            <span class="card__title">批改模式</span>
            <span v-if="running" class="muted small">批改中修改于下一题生效</span>
          </div>
          <div class="segmented">
            <button
              v-for="m in gradingModes"
              :key="m.v"
              class="segmented__item"
              :class="{ 'segmented__item--active': wf.gradingMode === m.v }"
              @click="saveWf({ gradingMode: m.v })"
            >{{ m.l }}</button>
          </div>
          <div class="muted small" style="margin-top: 6px">{{ GRADING_MODE_DESC[wf.gradingMode] }}</div>
          <div v-if="wf.gradingMode === 'unattended'" class="row" style="margin-top: 8px">
            <span class="small">提交倒计时</span>
            <input
              class="input input--sm"
              type="number"
              style="width: 72px"
              :value="wf.unattendedDelaySec"
              min="0"
              max="60"
              @change="saveWf({ unattendedDelaySec: Math.max(0, inputNum($event) || 0) })"
            />
            <span class="muted small">秒（0 = 评分后立即提交）</span>
          </div>
          <div v-if="wf.gradingMode === 'double'" class="row wf-double-row" style="margin-top: 8px">
            <span class="small wf-double-label">分差阈值</span>
            <input
              class="input input--sm wf-double-input"
              type="number"
              :value="wf.doubleThreshold"
              step="0.5"
              @change="saveWf({ doubleThreshold: inputNum($event) || 0 })"
            />
            <span class="small wf-double-label">分 · 提交倒计时</span>
            <input
              class="input input--sm wf-double-input"
              type="number"
              :value="wf.doubleDelaySec"
              min="0"
              max="60"
              @change="saveWf({ doubleDelaySec: Math.max(0, inputNum($event) || 0) })"
            />
            <span class="muted small wf-double-unit">秒</span>
          </div>
        </div>

        <!-- 控制按钮 -->
        <div class="row row--wrap">
          <span v-if="!running && wf && !simpleMode" class="planned-label">限批份数</span>
          <input
            v-if="!running && wf && !simpleMode"
            class="input input--sm"
            type="number"
            style="width: 84px"
            title="0 或留空 = 不限"
            placeholder="不限"
            :value="wf.plannedCount || undefined"
            min="0"
            max="9999"
            @change="saveWf({ plannedCount: inputNum($event) || 0 })"
          />
          <button v-if="!running" class="btn btn--primary" @click="doStart"><HandIcon name="play" :size="15" /> 开始批改</button>
          <button v-if="running && !paused" class="btn" @click="control('pause')"><HandIcon name="pause" :size="15" /> 暂停</button>
          <button v-if="running && paused" class="btn btn--primary" @click="control('resume')"><HandIcon name="play" :size="15" /> 继续</button>
          <button v-if="running" class="btn btn--danger" @click="control('stop')"><HandIcon name="stop" :size="15" /> 停止</button>
          <button
            v-if="!simpleMode && running && (state === 'awaiting_submit' || state === 'arbitrating' || paused)"
            class="btn"
            @click="control('skip')"
          >跳过此题</button>
        </div>

        <!-- 等待提交（试改） -->
        <div v-if="!simpleMode && state === 'awaiting_submit' && gradingMode === 'trial'" class="card card--flat">
          <div class="card__head"><span class="card__title">提交确认</span></div>
          <div class="muted small">试改模式：请在纠错窗口中核对得分并提交（窗口已自动弹出，误关闭可重新打开）</div>
          <button class="btn btn--sm" style="margin-top: 8px" @click="control('correction')">打开纠错窗口</button>
        </div>

        <!-- 双评仲裁 -->
        <div v-if="!simpleMode && arbitrate && state === 'arbitrating'" class="card card--flat">
          <div class="card__head"><span class="card__title" style="color: var(--warning)">双评分差超阈值，请人工仲裁</span></div>
          <div class="row row--wrap">
            <span class="tag tag--primary">模型A：{{ arbitrate.record.scoreA ?? '-' }}</span>
            <span class="tag">模型B：{{ arbitrate.record.scoreB ?? '-' }}</span>
            <span class="tag">阈值：±{{ arbitrate.threshold }}</span>
          </div>
          <div v-if="arbBias.A >= arbBias.B + 2 || arbBias.B >= arbBias.A + 2" class="muted small" style="margin-top: 6px">
            历史仲裁更接近模型{{ arbBias.A >= arbBias.B + 2 ? 'A' : 'B' }}（{{ arbBias.A }}:{{ arbBias.B }}），建议值已改为该模型分数
          </div>
          <div class="row" style="margin-top: 8px">
            <input
              :value="arbScore ?? ''"
              class="input input--sm"
              type="number"
              style="width: 110px"
              @input="onArbInput"
              :min="scoreCfg.min"
              :max="scoreCfg.max"
              :step="scoreCfg.step"
            />
            <span class="muted small">分</span>
            <button class="btn btn--primary btn--sm" :disabled="arbScore === null" @click="applyArbiter">应用仲裁分</button>
          </div>
        </div>

        <!-- 解析失败人工给分 -->
        <div v-if="!simpleMode && state === 'paused_parseFailed'" class="card card--flat">
          <div class="card__head"><span class="card__title">AI 输出无法解析，请人工给分</span></div>
          <div v-if="enabledSubs.length > 1" class="muted small">
            共 {{ enabledSubs.length }} 个小题（{{ enabledSubs.map((s) => s.name).join('、') }}），按顺序输入，逗号分隔
          </div>
          <div class="row" style="margin-top: 8px">
            <input
              v-model="manualScore"
              class="input input--sm"
              style="width: 150px"
              :placeholder="enabledSubs.length > 1 ? `如 ${enabledSubs.map(() => '0').join(',')}` : `${scoreCfg.min}~${scoreCfg.max}`"
              @keyup.enter="submitManualScore"
            />
            <button class="btn btn--primary btn--sm" :disabled="!parseManualScores()" @click="submitManualScore">提交人工分</button>
            <button class="btn btn--sm" @click="control('reject')">跳过</button>
          </div>
        </div>

        <!-- 最近一题 -->
        <div v-if="!simpleMode && lastRecord" class="card card--flat">
          <div class="card__head">
            <span class="card__title">第 {{ lastRecord.seq }} 题 · 得分 {{ lastRecord.finalScore ?? '-' }} 分</span>
            <span class="spacer"></span>
            <span v-if="lastRecord.submitStatus === 'auto' || lastRecord.submitStatus === 'manual'" class="tag tag--success">已提交</span>
            <span v-else-if="lastRecord.submitStatus === 'skipped'" class="tag">已跳过</span>
            <span v-else-if="lastRecord.submitStatus === 'failed'" class="tag tag--danger">失败</span>
            <span v-else class="tag tag--primary">进行中</span>
          </div>
          <div v-if="lastRecord.subScores.length" class="sub-score-grid">
            <div v-for="(s, i) in lastRecord.subScores" :key="`${s.subId}-${i}`" class="sub-score-chip">
              <span class="sub-score-name">{{ s.name }}</span>
              <span class="sub-score-value">{{ typeof s.finalScore === 'number' ? `${s.finalScore} 分` : '未给分' }}</span>
              <span v-if="s.arbited" class="sub-score-arbit" title="该小题分数由仲裁产生">仲</span>
            </div>
          </div>
          <div v-if="lastRecord.usedModels.length" class="row row--wrap" style="margin-top: 6px">
            <span v-for="(m, i) in lastRecord.usedModels" :key="i" class="tag small">{{ m }}</span>
          </div>
          <div v-if="lastRecord.ocrText" class="muted small" style="margin-top: 6px; max-height: 54px; overflow: auto">
            {{ lastRecord.ocrText }}
          </div>
        </div>

        <!-- 统计 -->
        <div v-if="!simpleMode && stats" class="card card--flat">
          <div class="stat-grid">
            <div class="stat"><div class="stat__v">{{ stats.total }}</div><div class="stat__k">已批</div></div>
            <div class="stat"><div class="stat__v">{{ stats.submitted }}</div><div class="stat__k">已提交</div></div>
            <div class="stat"><div class="stat__v">{{ stats.arbitrated }}</div><div class="stat__k">仲裁数</div></div>
            <div class="stat"><div class="stat__v">{{ stats.avgScore.toFixed(2) }}</div><div class="stat__k">平均分</div></div>
          </div>
          <div class="row row--between muted small" style="margin-top: 8px">
            <span>最低分 {{ stats.minScore.toFixed(2) }}</span>
            <span>最高分 {{ stats.maxScore.toFixed(2) }}</span>
          </div>
          <div class="row" style="margin-top: 8px">
            <button class="btn btn--sm" style="flex: 1" @click="openHistory"><HandIcon name="history" :size="14" /> 阅卷历史</button>
            <button class="btn btn--sm" style="flex: 1" @click="doAnalysis"><HandIcon name="report" :size="14" /> 答题报告</button>
          </div>
        </div>

      </div>
    </div>
  </div>
</template>
