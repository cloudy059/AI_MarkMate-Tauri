<script setup lang="ts">
/** 手绘便签风格图标：圆润线条 + 浅色填充，配色跟随 CSS 变量 */
withDefaults(defineProps<{ name: string; size?: number; fill?: string }>(), { size: 18 })
</script>

<template>
  <svg
    class="hand-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-if="name === 'cloud'">
      <path :fill="fill || 'var(--primary-soft)'" d="M6.5 17.5h11a3.5 3.5 0 0 0 .3-7 5 5 0 0 0-9.5-1.2A4.2 4.2 0 0 0 6.5 17.5Z" />
    </template>
    <template v-else-if="name === 'gear'">
      <circle cx="12" cy="12" r="3.2" :fill="fill || 'var(--warning-soft)'" />
      <path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18" />
    </template>
    <template v-else-if="name === 'list'">
      <rect x="4" y="4.5" width="16" height="15" rx="3" :fill="fill || 'var(--primary-soft)'" />
      <path d="M8 9h8M8 12.5h8M8 16h5" />
    </template>
    <template v-else-if="name === 'grid'">
      <rect x="4" y="4" width="7" height="7" rx="2" :fill="fill || 'var(--danger-soft)'" />
      <rect x="13" y="4" width="7" height="7" rx="2" :fill="fill || 'var(--primary-soft)'" />
      <rect x="4" y="13" width="7" height="7" rx="2" :fill="fill || 'var(--warning-soft)'" />
      <rect x="13" y="13" width="7" height="7" rx="2" :fill="fill || 'var(--purple-soft)'" />
    </template>
    <template v-else-if="name === 'play'">
      <path d="M8 5.5c0-.8.9-1.3 1.6-.9l9 6.5c.6.4.6 1.4 0 1.8l-9 6.5c-.7.4-1.6-.1-1.6-.9v-13Z" :fill="fill || 'var(--primary-soft)'" />
    </template>
    <template v-else-if="name === 'pause'">
      <rect x="6.5" y="5" width="3.8" height="14" rx="1.6" :fill="fill || 'var(--warning-soft)'" />
      <rect x="13.7" y="5" width="3.8" height="14" rx="1.6" :fill="fill || 'var(--warning-soft)'" />
    </template>
    <template v-else-if="name === 'stop'">
      <rect x="6" y="6" width="12" height="12" rx="2.5" :fill="fill || 'var(--danger-soft)'" />
    </template>
    <template v-else-if="name === 'close'">
      <circle cx="12" cy="12" r="9" :fill="fill || 'var(--danger-soft)'" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </template>
    <template v-else-if="name === 'minus'">
      <circle cx="12" cy="12" r="9" :fill="fill || 'var(--primary-soft)'" />
      <path d="M8.5 12h7" />
    </template>
    <template v-else-if="name === 'home'">
      <path d="M4.5 11 12 4.5 19.5 11" />
      <path d="M6.5 10.5V19h11v-8.5" :fill="fill || 'var(--primary-soft)'" />
      <path d="M10 19v-4h4v4" />
    </template>
    <template v-else-if="name === 'sparkle'">
      <path d="M12 3.5 13.8 10l6.5 1.8-6.5 1.8L12 20l-1.8-6.4L3.7 11.8 10.2 10 12 3.5Z" :fill="fill || 'var(--warning-soft)'" />
    </template>
    <template v-else-if="name === 'history'">
      <circle cx="12" cy="12" r="8.5" :fill="fill || 'var(--purple-soft)'" />
      <path d="M12 7.5V12l3 2M5.5 9.5A8.5 8.5 0 1 1 5 15" />
    </template>
    <template v-else-if="name === 'report'">
      <rect x="4.5" y="5" width="15" height="14" rx="3" :fill="fill || 'var(--primary-soft)'" />
      <path d="M8 15.5v-4M12 15.5V9M16 15.5v-6" />
    </template>
    <template v-else-if="name === 'edit'">
      <path d="M4.5 19.5h4L19 9a2.1 2.1 0 0 0-3-3L5.5 16.5l-1 3Z" :fill="fill || 'var(--danger-soft)'" />
      <path d="M14.5 7.5 18 11" />
    </template>
    <template v-else-if="name === 'camera'">
      <path d="M4 8.5h3l1.3-2h7.4L17 8.5h3a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18v-8A1.5 1.5 0 0 1 4 8.5Z" :fill="fill || 'var(--primary-soft)'" />
      <circle cx="12" cy="13.7" r="3.3" :fill="fill || 'var(--surface)'" />
    </template>
    <template v-else-if="name === 'palette'">
      <path d="M12 3a9 9 0 1 0 0 18h1.3a2 2 0 0 0 1.6-3.2 1.6 1.6 0 0 1 1.3-2.6H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3Z" :fill="fill || 'var(--surface)'" />
      <circle cx="8" cy="10" r="1.2" fill="var(--danger)" stroke="none" />
      <circle cx="12" cy="7.8" r="1.2" fill="var(--warning)" stroke="none" />
      <circle cx="16.2" cy="10" r="1.2" fill="var(--primary)" stroke="none" />
      <circle cx="8.2" cy="14.5" r="1.2" fill="var(--purple)" stroke="none" />
    </template>
    <template v-else>
      <circle cx="12" cy="12" r="8.5" :fill="fill || 'var(--primary-soft)'" />
      <path d="M9 12h6M12 9v6" />
    </template>
  </svg>
</template>

<style scoped>
.hand-icon { display: inline-block; vertical-align: -3px; flex: none; }
</style>
