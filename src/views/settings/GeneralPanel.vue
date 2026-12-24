<script setup lang="ts">
defineProps<{
  analysisLoading?: boolean
}>()

const emit = defineEmits<{
  analysis: []
}>()
</script>

<template>
  <div class="stack">
    <button
      class="btn btn--sm btn--block"
      :disabled="analysisLoading"
      @click="emit('analysis')"
    >{{ analysisLoading ? '生成中…' : '答题报告' }}</button>
  </div>
</template>
