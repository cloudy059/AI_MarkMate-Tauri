<script setup lang="ts">
import { onMounted, ref } from 'vue'
import api from '@/core/api'
import { nativeWindows } from '@/core/bridge'
import MarkdownView from '@/components/MarkdownView.vue'
import HandIcon from '@/components/HandIcon.vue'
import '../../styles/history.css'
import '../../styles/analysis.css'

const md = ref('')
const loading = ref(true)
const exporting = ref(false)
const error = ref('')
const notice = ref('')

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function close(): void {
  void nativeWindows.close('analysis')
}

async function exportReport(): Promise<void> {
  if (exporting.value || !md.value) return
  exporting.value = true
  notice.value = ''
  try {
    const path = await api.exportAnalysis(md.value)
    if (path) notice.value = `已导出至：${path}`
  } catch (err) {
    error.value = errMsg(err)
  } finally {
    exporting.value = false
  }
}

onMounted(async () => {
  let saved = ''
  try {
    const [report, stats] = await Promise.all([api.getSavedAnalysis(), api.getGradingStats()])
    saved = report ?? ''
    // 重启后无本场批改记录时直接复用本地报告；本场有新记录则重新生成并覆盖
    if (saved.trim() && !stats.lastRecord) {
      md.value = saved
      notice.value = '已载入本地保存的报告'
      return
    }
    md.value = await api.generateAnalysis()
  } catch (err) {
    if (saved.trim()) {
      md.value = saved
      notice.value = '生成失败，已载入本地保存的报告'
    } else {
      error.value = errMsg(err)
    }
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="window analysis-window">
    <div class="titlebar titlebar--drag" data-tauri-drag-region="deep">
      <span class="titlebar__title">答题报告</span>
      <span class="titlebar__spacer"></span>
      <button class="icon-btn icon-btn--danger" title="关闭" @click="close"><HandIcon name="close" :size="15" /></button>
    </div>

    <div class="scroll analysis-body">
      <div v-if="error" class="notice notice--danger">{{ error }}</div>
      <div v-else-if="loading" class="empty">正在生成答题报告…</div>
      <MarkdownView v-else :content="md" />
    </div>

    <div class="analysis-foot">
      <span v-if="notice" class="muted small">{{ notice }}</span>
      <span class="spacer"></span>
      <button class="btn" @click="close">关闭</button>
      <button class="btn btn--primary" :disabled="exporting || !md" @click="exportReport">
        {{ exporting ? '导出中…' : '导出报告' }}
      </button>
    </div>
  </div>
</template>
