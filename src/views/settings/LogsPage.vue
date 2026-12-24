<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/core/api'
import MarkdownView from '@/components/MarkdownView.vue'
import { unwrap, errMsg, fmtTime, PHASE_LABEL } from '@/views/sidebar/useGrading'
import type { LogEntry } from '@shared/types'

defineProps<{ section?: string }>()

const dates = ref<string[]>([])
const date = ref('')
const entries = ref<LogEntry[]>([])
const loading = ref(false)
const phase = ref('')
const sessionId = ref('')
const expanded = ref<string | null>(null)
const note = ref('')
function flash(t: string): void {
  note.value = t
  setTimeout(() => {
    if (note.value === t) note.value = ''
  }, 4200)
}

const sessions = computed(() => Array.from(new Set(entries.value.map((e) => e.sessionId))))
const phases = computed(() => Array.from(new Set(entries.value.map((e) => e.phase))))
const filtered = computed(() =>
  entries.value.filter(
    (e) => (!phase.value || e.phase === phase.value) && (!sessionId.value || e.sessionId === sessionId.value)
  )
)

function rowKey(r: LogEntry): string {
  return `${r.ts}-${r.seq}-${r.phase}`
}
function toggleExpand(k: string): void {
  expanded.value = expanded.value === k ? null : k
}
function phaseLabel(p: string): string {
  return PHASE_LABEL[p]?.label ?? p
}
function phaseTag(p: string): string {
  return PHASE_LABEL[p]?.tag ?? ''
}
function levelTag(level: LogEntry['level']): string {
  return level === 'error' ? 'tag--danger' : level === 'warn' ? 'tag--warning' : ''
}
function selectVal(e: Event): string {
  return (e.target as HTMLSelectElement).value
}
function onSessionChange(e: Event): void {
  sessionId.value = selectVal(e)
  void query()
}

async function refreshDates(): Promise<void> {
  try {
    const list = await api.listLogDates()
    dates.value = list
    if (!date.value) date.value = list[0] ?? ''
  } catch (err) {
    flash(errMsg(err))
  }
}
async function query(): Promise<void> {
  if (!date.value) return
  loading.value = true
  try {
    entries.value = await api.queryLogs({
      date: date.value,
      ...(sessionId.value ? { sessionId: sessionId.value } : {})
    })
  } catch (err) {
    flash(errMsg(err))
  } finally {
    loading.value = false
  }
}
async function openFolder(): Promise<void> {
  try {
    await api.openLogsFolder()
  } catch (err) {
    flash(errMsg(err))
  }
}

// ---------------- 答题报告 ----------------
const analysisMd = ref('')
const analysisLoading = ref(false)
const analysisExporting = ref(false)
async function genAnalysis(): Promise<void> {
  analysisLoading.value = true
  try {
    analysisMd.value = unwrap(await api.generateAnalysis())
  } catch (err) {
    flash(errMsg(err))
  } finally {
    analysisLoading.value = false
  }
}
async function exportAnalysis(): Promise<void> {
  if (!analysisMd.value.trim()) {
    flash('请先生成报告')
    return
  }
  analysisExporting.value = true
  try {
    const p = await api.exportAnalysis(analysisMd.value)
    if (p) flash(`报告已导出至：${p}`)
  } catch (err) {
    flash(errMsg(err))
  } finally {
    analysisExporting.value = false
  }
}

onMounted(async () => {
  await refreshDates()
  await query()
})
watch(date, () => void query())
</script>

<template>
  <div class="logs-page">
    <h3 class="page-title">批改日志</h3>
    <p class="page-desc">
      按天存储的全链路日志：识别、模型回复、分数解析、填写提交均可追溯；截图保存在 captures 子目录。
    </p>

    <div v-if="note" class="notice small" style="margin-bottom: 10px">{{ note }}</div>

    <!-- 筛选工具栏 -->
    <div class="grid grid--2">
      <div class="field">
        <label class="label">日期</label>
        <select class="select" :value="date" @change="date = selectVal($event)">
          <option v-for="d in dates" :key="d" :value="d">{{ d }}</option>
        </select>
      </div>
      <div class="field">
        <label class="label">阶段（全部）</label>
        <select class="select" :value="phase" @change="phase = selectVal($event)">
          <option value="">全部阶段</option>
          <option v-for="p in phases" :key="p" :value="p">{{ phaseLabel(p) }}</option>
        </select>
      </div>
      <div class="field">
        <label class="label">批改会话（全部）</label>
        <select class="select" :value="sessionId" @change="onSessionChange">
          <option value="">全部会话</option>
          <option v-for="s in sessions" :key="s" :value="s">{{ s }}</option>
        </select>
      </div>
      <div class="field">
        <label class="label">操作</label>
        <div class="row">
          <button class="btn btn--sm" :disabled="loading" @click="query">{{ loading ? '刷新中…' : '刷新' }}</button>
          <button class="btn btn--sm" @click="openFolder">打开日志目录</button>
        </div>
      </div>
    </div>
    <div class="muted small" style="margin: 8px 0">当前应用数据目录中的日志最多保留 30 天。</div>

    <!-- 日志表格 -->
    <div class="card card--flat">
      <table class="log-table">
        <thead>
          <tr>
            <th>时间</th>
            <th>序号</th>
            <th>级别</th>
            <th>阶段</th>
            <th>模型</th>
            <th>耗时</th>
            <th>分数</th>
            <th>详情 / 错误</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="r in filtered" :key="rowKey(r)">
            <tr class="log-row" @click="toggleExpand(rowKey(r))">
              <td class="nowrap">{{ fmtTime(r.ts) }}</td>
              <td>{{ r.seq ? `#${r.seq}` : '-' }}</td>
              <td><span class="tag" :class="levelTag(r.level)">{{ r.level }}</span></td>
              <td><span class="tag" :class="phaseTag(r.phase)">{{ phaseLabel(r.phase) }}</span></td>
              <td class="small">{{ r.provider ? `${r.provider}/` : '' }}{{ r.model ?? '' }}</td>
              <td class="nowrap">{{ r.latencyMs != null ? `${r.latencyMs}ms` : '' }}</td>
              <td>
                <strong v-if="r.finalScore != null">{{ r.finalScore }}</strong>
                <span v-else-if="r.parsedScore != null">{{ r.parsedScore }}</span>
              </td>
              <td class="small" :class="r.error ? 'log-err' : 'muted'">
                {{ r.error ?? r.detail ?? '' }}
              </td>
            </tr>
            <tr v-if="expanded === rowKey(r)" class="log-detail-row">
              <td colspan="8">
                <div class="stack small">
                  <div v-if="r.ocrText"><span class="muted">识别文本：</span><div class="log-raw">{{ r.ocrText }}</div></div>
                  <div v-if="r.rawResponse"><span class="muted">模型原始回复：</span><div class="log-raw">{{ r.rawResponse }}</div></div>
                  <div v-if="r.imgHash"><span class="muted">图像指纹：</span><code>{{ r.imgHash }}</code></div>
                  <div v-if="r.state"><span class="muted">批改状态：</span>{{ r.state }}</div>
                  <div v-if="r.detail"><span class="muted">详情：</span><div class="log-raw">{{ r.detail }}</div></div>
                  <div v-if="r.error" class="log-err"><span class="muted">错误：</span>{{ r.error }}</div>
                </div>
              </td>
            </tr>
          </template>
          <tr v-if="filtered.length === 0">
            <td colspan="8" class="empty">暂无日志</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 答题报告 -->
    <div class="card card--flat" style="margin-top: 14px">
      <div class="card__head">
        <span class="card__title">答题报告</span>
        <span class="spacer"></span>
        <button class="btn btn--sm" :disabled="analysisLoading" @click="genAnalysis">
          {{ analysisLoading ? '生成中…' : '生成报告' }}
        </button>
        <button class="btn btn--sm btn--primary" :disabled="analysisExporting || !analysisMd" @click="exportAnalysis">
          {{ analysisExporting ? '导出中…' : '导出报告' }}
        </button>
      </div>
      <div v-if="analysisMd" class="md-preview-pane">
        <MarkdownView :content="analysisMd" />
      </div>
      <div v-else class="muted small">点击「生成报告」汇总本场批改数据，生成后可导出 Markdown 文件。</div>
    </div>
  </div>
</template>
