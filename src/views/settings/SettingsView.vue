<script setup lang="ts">
import { computed } from 'vue'
import ModelsPage from './ModelsPage.vue'
import MarkingPage from './MarkingPage.vue'
import PresetsPage from './PresetsPage.vue'
import LogsPage from './LogsPage.vue'
import {
  DEFAULT_SETTINGS_PAGE,
  normalizeSettingsPage,
  ensureSettingsPage,
  settingsPageByKey,
  parseBase,
  parseSection
} from './pageMap'
import './../../styles/settings.css'

const props = defineProps<{ page: string }>()
const emit = defineEmits<{
  exit: []
  navigate: [page: string]
}>()

/** 归一化页键：旧键 → 合并页分区键；未知键回落默认页 */
const normalized = computed(() => ensureSettingsPage(normalizeSettingsPage(props.page || DEFAULT_SETTINGS_PAGE)))
const base = computed(() => parseBase(normalized.value))
const section = computed(() => parseSection(normalized.value))
const activeDef = computed(() => settingsPageByKey(normalized.value))

const componentMap = {
  models: ModelsPage,
  marking: MarkingPage,
  presets: PresetsPage,
  logs: LogsPage
} as const

const currentComponent = computed(
  () => componentMap[base.value as keyof typeof componentMap] ?? null
)
</script>

<template>
  <div class="settings-view">
    <!-- 与原项目一致：顶部仅返回控制台 + 当前页标题，不设顶层页签 -->
    <div class="settings-nav">
      <button class="btn btn--sm" @click="emit('exit')">‹ 返回控制台</button>
      <span class="settings-nav__title">{{ activeDef?.label ?? '设置' }}</span>
      <span class="spacer"></span>
    </div>

    <!-- 两页合并页内部按分区切换；预设/日志仅由通用设置入口进入 -->
    <div class="settings-body scroll">
      <component :is="currentComponent" v-if="currentComponent" :section="section" />
      <div v-else class="empty">未知设置页</div>
    </div>
  </div>
</template>
