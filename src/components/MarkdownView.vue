<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import { renderMarkdown } from './markdown'

const props = defineProps<{ content: string }>()

const html = ref('')
const loading = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null
let seq = 0

async function run(content: string): Promise<void> {
  const my = ++seq
  loading.value = true
  try {
    const out = await renderMarkdown(content)
    if (my === seq) html.value = out
  } catch {
    if (my === seq) html.value = '<p>（内容渲染失败）</p>'
  } finally {
    if (my === seq) loading.value = false
  }
}

watch(
  () => props.content,
  (v) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void run(v ?? ''), 40)
  },
  { immediate: true }
)

onUnmounted(() => {
  if (timer) clearTimeout(timer)
  seq++
})
</script>

<template>
  <div class="md-wrap">
    <!-- 渲染结果由 markdown.ts 做过 html:false + 安全清理，可直接 v-html -->
    <!-- eslint-disable-next-line vue/no-v-html -->
    <div class="md" v-html="html"></div>
    <div v-if="loading" class="md-loading muted small">（正在渲染…）</div>
  </div>
</template>
