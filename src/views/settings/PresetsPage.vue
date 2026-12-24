<script setup lang="ts">
import { ref } from 'vue'
import api from '@/core/api'
import { useConfig, genId, fmtDateTime, errMsg } from '@/views/sidebar/useGrading'
import type { Preset } from '@shared/types'

// 声明 section 以免被当作透传属性（本页不分区）
defineProps<{ section?: string }>()

const { cfg, patch, reload } = useConfig()
const modal = ref<Preset | null>(null)
const qTypes = ref('')
const subjects = ref('')
const note = ref('')
function flash(t: string): void {
  note.value = t
  setTimeout(() => {
    if (note.value === t) note.value = ''
  }, 4000)
}

/** 从当前配置生成快照 */
function snapshotOf(): Preset['snapshot'] {
  return {
    workflow: cfg.value.workflow,
    scoreConfig: cfg.value.scoreConfig,
    subQuestions: cfg.value.subQuestions,
    scoringStandards: cfg.value.scoringStandards,
    activeStandardIndex: cfg.value.activeStandardIndex
  }
}

function newPreset(): Preset {
  return {
    id: genId('preset'),
    name: '',
    matchRules: { questionTypes: [], subjects: [] },
    snapshot: snapshotOf(),
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
}

function saveList(list: Preset[]): void {
  patch({ presets: list })
}
function savePreset(p: Preset): void {
  const exists = cfg.value.presets.some((x) => x.id === p.id)
  saveList(
    exists
      ? cfg.value.presets.map((x) => (x.id === p.id ? p : x))
      : [
          ...cfg.value.presets,
          { ...p, snapshot: Object.keys(p.snapshot).length > 0 ? p.snapshot : snapshotOf() }
        ]
  )
}

function applyPreset(p: Preset): void {
  patch(p.snapshot as Record<string, unknown>)
  flash(`已应用预设方案「${p.name}」`)
}
function renamePreset(p: Preset): void {
  const name = window.prompt('重命名预设方案', p.name)
  if (name && name.trim()) savePreset({ ...p, name: name.trim(), updatedAt: Date.now() })
}
function removePreset(id: string): void {
  if (window.confirm('删除该预设？')) saveList(cfg.value.presets.filter((x) => x.id !== id))
}

function summary(p: Preset): string {
  const wf = p.snapshot.workflow
  const sc = p.snapshot.scoreConfig
  const parts: string[] = []
  if (wf)
    parts.push(
      `${wf.mode === 'A' ? '多模态直评' : wf.mode === 'B' ? '本机OCR' : '云端OCR'} · ${wf.gradingMode === 'trial' ? '试改' : wf.gradingMode === 'unattended' ? '无人值守' : '双评'}`
    )
  if (sc) parts.push(`总分 ${sc.total}`)
  if (p.snapshot.subQuestions?.length) parts.push(`${p.snapshot.subQuestions.length} 个小题`)
  return parts.join(' · ')
}

function isExisting(p: Preset | null): boolean {
  return !!p && cfg.value.presets.some((x) => x.id === p.id)
}

function openModal(p: Preset): void {
  modal.value = {
    ...p,
    matchRules: {
      questionTypes: [...p.matchRules.questionTypes],
      subjects: [...p.matchRules.subjects]
    }
  }
  qTypes.value = p.matchRules.questionTypes.join(', ')
  subjects.value = p.matchRules.subjects.join(', ')
}

const splitList = (v: string): string[] => v.split(/[,，\s]+/).filter(Boolean)

function snapshotBrief(p: Preset): string {
  const s = p.snapshot
  return [
    s.workflow ? '工作流' : '',
    s.scoreConfig ? '分值' : '',
    s.subQuestions ? `小题(${s.subQuestions.length})` : '',
    s.scoringStandards ? '评分标准' : ''
  ]
    .filter(Boolean)
    .join(' / ')
}

function confirmModal(): void {
  const m = modal.value
  if (!m) return
  if (!m.name.trim()) {
    flash('请填写预设名称')
    return
  }
  m.matchRules = {
    questionTypes: splitList(qTypes.value),
    subjects: splitList(subjects.value)
  }
  savePreset({ ...m, updatedAt: Date.now() })
  modal.value = null
  flash('已保存')
}

async function doExport(): Promise<void> {
  try {
    const r = await api.exportConfig()
    if (r) flash(`配置已导出至：${r}`)
  } catch (err) {
    flash(errMsg(err))
  }
}
async function doImport(): Promise<void> {
  try {
    const r = await api.importConfig()
    if (r) {
      reload()
      flash('配置导入成功')
    }
  } catch (err) {
    flash(errMsg(err))
  }
}
</script>

<template>
  <div class="presets-page">
    <h3 class="page-title">预设方案管理</h3>
    <p class="page-desc">
      保存多套完整配置方案（工作流 / 分值 / 小题 / 评分标准）一键切换；可按题型/学科自动匹配。
    </p>

    <div v-if="note" class="notice small" style="margin-bottom: 10px">{{ note }}</div>

    <div class="notice small">
      新建预设抓取当前配置快照；应用预设会立即覆盖当前配置；开始批改时按评分标准的题型/学科自动匹配。
    </div>

    <button class="btn btn--primary" style="margin: 12px 0" @click="openModal(newPreset())">
      + 从当前配置创建快照
    </button>

    <div v-if="cfg.presets.length === 0" class="empty">暂无预设方案</div>
    <div v-else class="stack">
      <div v-for="p in cfg.presets" :key="p.id" class="card card--flat preset-card">
        <div class="row row--wrap">
          <span class="card__title">{{ p.name }}</span>
          <span v-for="t in p.matchRules.questionTypes" :key="`t-${t}`" class="tag tag--primary">题型：{{ t }}</span>
          <span v-for="s in p.matchRules.subjects" :key="`s-${s}`" class="tag">学科：{{ s }}</span>
        </div>
        <div class="muted small" style="margin-top: 6px">
          {{ summary(p) }} · 创建于 {{ fmtDateTime(p.createdAt) }} · 更新于 {{ fmtDateTime(p.updatedAt) }}
        </div>
        <div class="row row--wrap" style="margin-top: 10px">
          <button class="btn btn--sm btn--primary" @click="applyPreset(p)">应用</button>
          <button class="btn btn--sm" @click="openModal(p)">编辑</button>
          <button class="btn btn--sm" @click="renamePreset(p)">重命名</button>
          <button class="btn btn--sm btn--danger" @click="removePreset(p.id)">删除</button>
        </div>
      </div>
    </div>

    <!-- 编辑 / 新建 -->
    <div v-if="modal" class="card card--flat" style="margin-top: 14px">
      <div class="card__head">
        <span class="card__title">{{ isExisting(modal) ? '编辑预设' : '新建预设' }}</span>
      </div>
      <div class="field">
        <label class="label">预设名称</label>
        <input class="input" v-model="modal.name" placeholder="例：解三角形大题标准方案" />
      </div>
      <div class="field" style="margin-top: 8px">
        <label class="label">自动匹配 · 题型（多个用逗号分隔）</label>
        <input class="input" v-model="qTypes" placeholder="例：解答题、应用题" />
        <span class="muted small">留空表示不按题型匹配</span>
      </div>
      <div class="field" style="margin-top: 8px">
        <label class="label">自动匹配 · 学科（多个用逗号分隔）</label>
        <input class="input" v-model="subjects" placeholder="例：数学、物理" />
        <span class="muted small">留空表示不按学科匹配；题型与学科需同时命中才触发</span>
      </div>
      <div class="notice small" style="margin-top: 10px">
        该预设保存的快照内容：{{ snapshotBrief(modal) }}
      </div>
      <div class="row" style="margin-top: 10px">
        <button class="btn btn--primary btn--sm" @click="confirmModal">保存</button>
        <button class="btn btn--sm" @click="modal = null">取消</button>
      </div>
    </div>

    <!-- 导入 / 导出 -->
    <div class="card card--flat" style="margin-top: 20px">
      <div class="card__head"><span class="card__title">导入 / 导出</span></div>
      <p class="muted small">
        全部配置（含全部预设方案与密钥）可导出 JSON 或导入，便于在不同电脑之间迁移。
      </p>
      <div class="row" style="margin-top: 10px">
        <button class="btn btn--sm" @click="doExport">↧ 导出配置</button>
        <button class="btn btn--sm" @click="doImport">↥ 导入配置</button>
      </div>
    </div>
  </div>
</template>
