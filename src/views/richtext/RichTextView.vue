<script setup lang="ts">
import { ref } from 'vue'
import api from '@/core/api'
import type { RichTextInitPayload } from '@shared/types'
import RichTextEditor from '@/components/RichTextEditor.vue'
import HandIcon from '@/components/HandIcon.vue'
import '../../styles/editor.css'

const init = ref<RichTextInitPayload | null>(null)
const md = ref('')
const saving = ref(false)
const polishing = ref(false)
const polishError = ref('')
const editor = ref<InstanceType<typeof RichTextEditor> | null>(null)

// 宿主在创建窗口时把 payload 存入 Rust 状态；窗口内按 label 取回，避免加载时序竞争
api.onRichTextInit((data) => {
  init.value = data
  md.value = data.value ?? ''
})

async function save(): Promise<void> {
  if (saving.value) return
  saving.value = true
  try {
    // 可视化模式下把 DOM 的最新改动同步回 Markdown 再提交
    const value = editor.value?.flush() ?? md.value
    md.value = value
    api.submitRichText(value)
  } finally {
    saving.value = false
  }
}

function cancel(): void {
  api.cancelRichText()
}

async function polish(): Promise<void> {
  if (polishing.value) return
  const text = (editor.value?.flush() ?? md.value).trim()
  if (!text) return
  polishing.value = true
  polishError.value = ''
  try {
    const res = await api.aiPolish(text)
    const err = res && typeof res === 'object' && '__error' in res
      ? String((res as { __error: string }).__error)
      : null
    if (err) throw new Error(err)
    if (!res.ok) throw new Error(res.error || 'AI 润色失败')
    if (res.text?.trim()) md.value = res.text
  } catch (err) {
    polishError.value = err instanceof Error ? err.message : String(err)
  } finally {
    polishing.value = false
  }
}
</script>

<template>
  <div class="window rte-window">
    <div class="titlebar titlebar--drag" data-tauri-drag-region="deep">
      <span class="titlebar__title"><HandIcon name="edit" :size="15" /> {{ init?.title || '编辑内容' }}</span>
      <span class="muted small">支持 Markdown、LaTeX 公式与图片</span>
      <span class="titlebar__spacer"></span>
      <button class="btn btn--sm" title="取消（不保存）" @click="cancel">取消</button>
      <button class="btn btn--sm btn--primary" :disabled="saving || !init" title="保存 (Ctrl+S)" @click="save">保存</button>
      <button class="icon-btn icon-btn--danger" title="关闭" @click="cancel"><HandIcon name="close" :size="15" /></button>
    </div>

    <div v-if="!init" class="scroll" style="display: flex; align-items: center; justify-content: center">
      <span class="muted">正在加载编辑器…</span>
    </div>
    <div v-else class="rte-window-body" style="flex: 1; min-height: 0; display: flex">
      <RichTextEditor
        :key="init.token"
        ref="editor"
        v-model="md"
        :standard-id="init.standardId"
        :placeholder="init.placeholder"
        :polishing="polishing"
        @save="save"
        @polish="polish"
      />
      <div v-if="polishError" class="rte-notice" style="align-self: flex-start; margin: 8px">{{ polishError }}</div>
    </div>
  </div>
</template>
