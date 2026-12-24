<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import api from '@/core/api'
import { nativeWindows, type DisplayInfo } from '@/core/bridge'
import type { AdjustBox, Rect } from '@shared/types'
import '../../styles/overlay.css'

interface OverlayPayload {
  kind: 'mark' | 'adjust'
  regionKind?: 'answer' | 'score' | 'submit'
  /** 标记目标中文名（如「答题区域」） */
  label: string
  boxes?: AdjustBox[]
  display: DisplayInfo
  windowLabel?: string
}

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
type HandleMode = typeof HANDLES[number] | 'move'

const payload = ref<OverlayPayload | null>(null)
const sel = ref<Rect | null>(null)
const pos = ref<{ x: number; y: number } | null>(null)
const boxes = ref<AdjustBox[]>([])
const hint = ref('正在加载标记层…')

const start = ref<{ x: number; y: number } | null>(null)
const drag = ref<{ key: string; mode: HandleMode; sx: number; sy: number; orig: Rect } | null>(null)

const isAdjust = computed(() => payload.value?.kind === 'adjust')
const isRect = computed(() => (payload.value?.regionKind ?? 'answer') === 'answer')

function boxColor(key: string): string {
  if (key === 'answer') return '#2563eb'
  if (key === 'score') return '#16a34a'
  if (key === 'submit') return '#d97706'
  return '#0d9488'
}

/** 全局 DIP 定位框 → 本显示器窗口局部坐标，并过滤不在本屏的框 */
function setBoxes(all: AdjustBox[], d: DisplayInfo): void {
  boxes.value = all
    .filter((b) =>
      b.rect.x < d.x + d.width && b.rect.x + b.rect.w > d.x &&
      b.rect.y < d.y + d.height && b.rect.y + b.rect.h > d.y
    )
    .map((b) => ({ ...b, rect: { x: b.rect.x - d.x, y: b.rect.y - d.y, w: b.rect.w, h: b.rect.h } }))
  const hasScore = boxes.value.some((b) => b.label === '分值输入框')
  hint.value = hasScore
    ? '定位框已显示：拖动框体移动，拖动白色圆点调整大小。请核对绿色「分值输入框」须覆盖整题总分输入框（通常与橙色「提交按钮」相邻），而非小题分数输入框'
    : '定位框已显示：拖动框体移动，拖动白色圆点调整大小。分小题场景：小题分值提交后平台自动累计总分，核对小题分框与提交按钮即可'
}

function onDown(e: MouseEvent): void {
  if (isAdjust.value || e.button !== 0) return
  start.value = { x: e.clientX, y: e.clientY }
  if (!isRect.value) pos.value = { x: e.clientX, y: e.clientY }
}

function onMove(e: MouseEvent): void {
  if (isAdjust.value) {
    const d = drag.value
    if (!d) return
    const dx = e.clientX - d.sx
    const dy = e.clientY - d.sy
    boxes.value = boxes.value.map((b) => {
      if (b.key !== d.key) return b
      if (d.mode === 'move') {
        return { ...b, rect: { x: d.orig.x + dx, y: d.orig.y + dy, w: d.orig.w, h: d.orig.h } }
      }
      let { x, y, w, h } = d.orig
      if (d.mode.includes('e')) w = Math.max(16, d.orig.w + dx)
      if (d.mode.includes('s')) h = Math.max(16, d.orig.h + dy)
      if (d.mode.includes('w')) { w = Math.max(16, d.orig.w - dx); x = d.orig.x + d.orig.w - w }
      if (d.mode.includes('n')) { h = Math.max(16, d.orig.h - dy); y = d.orig.y + d.orig.h - h }
      return { ...b, rect: { x, y, w, h } }
    })
    return
  }
  if (!isRect.value) { pos.value = { x: e.clientX, y: e.clientY }; return }
  const s = start.value
  if (!s) return
  sel.value = {
    x: Math.min(s.x, e.clientX), y: Math.min(s.y, e.clientY),
    w: Math.abs(e.clientX - s.x), h: Math.abs(e.clientY - s.y)
  }
}

function onUp(e: MouseEvent): void {
  if (isAdjust.value) { drag.value = null; return }
  const s = start.value
  start.value = null
  if (!s || e.button !== 0) return
  if (isRect.value) {
    const rect: Rect = {
      x: Math.min(s.x, e.clientX), y: Math.min(s.y, e.clientY),
      w: Math.abs(e.clientX - s.x), h: Math.abs(e.clientY - s.y)
    }
    if (rect.w >= 8 && rect.h >= 8) api.overlaySubmit({ rect })
    else sel.value = null
  } else {
    if (Math.abs(e.clientX - s.x) > 6 || Math.abs(e.clientY - s.y) > 6) return
    api.overlaySubmit({ point: { x: e.clientX, y: e.clientY } })
  }
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') api.overlayCancel()
}

function startDrag(e: MouseEvent, b: AdjustBox, mode: HandleMode): void {
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  drag.value = { key: b.key, mode, sx: e.clientX, sy: e.clientY, orig: { ...b.rect } }
}

function confirm(): void {
  const map: Record<string, Rect> = {}
  for (const b of boxes.value) map[b.key] = b.rect
  api.overlayAdjustSubmit(map)
}

onMounted(() => {
  document.addEventListener('mousedown', onDown)
  document.addEventListener('mousemove', onMove)
  document.addEventListener('mouseup', onUp)
  document.addEventListener('keydown', onKey)

  void (async () => {
    const label = getCurrentWindow().label
    const p = await nativeWindows.payload<OverlayPayload>(label)
    if (p) {
      payload.value = p
      const d = p.display ?? { id: 0, name: '', x: 0, y: 0, width: 0, height: 0, scaleFactor: 1, primary: true }
      if (p.kind === 'adjust') setBoxes(p.boxes ?? [], d)
      else hint.value = isRect.value
        ? `请按住鼠标左键，在屏幕上框选「${p.label}」，松开完成标记`
        : `请用鼠标左键点击「${p.label}」所在的位置完成标记`
    }
    // 兼容宿主通过 onOverlayInit 规范化推送的调整数据
    api.onOverlayInit((data) => {
      if (!isAdjust.value) return
      const d = { id: 0, name: '', x: data.bounds.x, y: data.bounds.y, width: data.bounds.width, height: data.bounds.height, scaleFactor: 1, primary: true }
      if (data.boxes.length) setBoxes(data.boxes, d)
    })
  })()
})

onUnmounted(() => {
  document.removeEventListener('mousedown', onDown)
  document.removeEventListener('mousemove', onMove)
  document.removeEventListener('mouseup', onUp)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div class="overlay-view">
    <div class="overlay-root" :style="{ cursor: isAdjust ? 'default' : 'crosshair' }">
      <div class="hint-bar">
        {{ hint }}<br />
        按 <span class="kbd">ESC</span> 取消
      </div>

      <!-- 标记模式 -->
      <template v-if="!isAdjust">
        <template v-if="isRect && sel">
          <!-- 仅在框外铺暗色遮罩，框选区域内部保持完全透明，便于看清所框选内容 -->
          <div class="sel-mask" :style="{ left: '0px', top: '0px', width: '100%', height: `${Math.max(0, sel.y)}px` }"></div>
          <div class="sel-mask" :style="{ left: '0px', top: `${sel.y + sel.h}px`, width: '100%', height: `calc(100% - ${sel.y + sel.h}px)` }"></div>
          <div class="sel-mask" :style="{ left: '0px', top: `${sel.y}px`, width: `${Math.max(0, sel.x)}px`, height: `${sel.h}px` }"></div>
          <div class="sel-mask" :style="{ left: `${sel.x + sel.w}px`, top: `${sel.y}px`, width: `calc(100% - ${sel.x + sel.w}px)`, height: `${sel.h}px` }"></div>
          <div
            class="sel-box"
            :style="{ left: `${sel.x}px`, top: `${sel.y}px`, width: `${sel.w}px`, height: `${sel.h}px` }"
          >
            <span class="sel-size">{{ Math.round(sel.w) }} × {{ Math.round(sel.h) }}</span>
          </div>
        </template>
        <div
          v-if="!isRect && pos"
          class="point-ghost"
          :style="{ left: `${pos.x}px`, top: `${pos.y}px` }"
        ></div>
      </template>

      <!-- 定位框调整模式 -->
      <template v-else>
        <div
          v-for="b in boxes"
          :key="b.key"
          class="adj-box"
          :style="{
            left: `${b.rect.x}px`, top: `${b.rect.y}px`,
            width: `${b.rect.w}px`, height: `${b.rect.h}px`,
            borderColor: boxColor(b.key), background: `${boxColor(b.key)}1e`
          }"
          @mousedown="(e) => startDrag(e, b, 'move')"
        >
          <span class="adj-label" :style="{ background: boxColor(b.key) }">{{ b.label }}</span>
          <span v-if="b.key !== 'answer'" class="adj-center"></span>
          <span
            v-for="h in HANDLES"
            :key="h"
            :class="[`adj-handle`, `adj-${h}`]"
            @mousedown="(e) => startDrag(e, b, h)"
          ></span>
        </div>
        <div class="adj-bar">
          <button class="adj-btn" @click="api.overlayCancel()">取消</button>
          <button class="adj-btn primary" @click="confirm">确认保存</button>
        </div>
      </template>
    </div>
  </div>
</template>
