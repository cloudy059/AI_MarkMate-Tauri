// ============================================================
// 窗口编排（由 core 窗口调用；等价于原 Electron 主进程 windows 模块）
// ============================================================
import type {
  AdjustBox,
  CorrectionInitPayload,
  GradingEvent,
  Rect,
  Region,
  RegionKind,
  RichTextInitPayload
} from '@shared/types'
import { EV, emit, listen, nativeScreen, nativeWindows, nativeOverlay, type DisplayInfo } from './bridge'
import { configStore } from './config'
import { captureFull, captureRegion } from './screenshot'
import { genId } from './utils'

const KIND_LABEL: Record<RegionKind, string> = {
  answer: '答题区域',
  score: '分值输入框',
  submit: '提交按钮'
}

export function broadcastGradingEvent(e: GradingEvent): void {
  void emit(EV.GradingEvent, e)
}

export function openSettings(page?: string): void {
  void nativeWindows.navigate(page ?? '')
}

export function toggleSidebar(force?: 'show' | 'hide'): void {
  void nativeWindows.toggleSidebar(force)
}

/** 一键定位时临时隐藏侧边栏，避免遮住阅卷页面 */
export async function hideSidebarForCapture(): Promise<() => Promise<void>> {
  const cfg = configStore.get()
  const wasVisible = !cfg.settings.sidebarHidden
  if (wasVisible) await nativeWindows.hide('sidebar')
  return async () => { if (wasVisible) await nativeWindows.show('sidebar') }
}

// ---------------- AI 纠错窗口 ----------------
export async function openCorrectionSession(payload: CorrectionInitPayload): Promise<void> {
  await nativeWindows.open({
    label: 'correction',
    route: '/correction',
    title: 'AI 评分纠错',
    width: 980,
    height: 700,
    minWidth: 820,
    minHeight: 560,
    alwaysOnTop: true,
    center: true,
    decorations: false,
    payload
  })
}

export async function closeCorrectionWindow(): Promise<void> {
  await nativeWindows.close('correction')
}

// ---------------- 独立富文本编辑窗口 ----------------
let richTextSession: RichTextInitPayload | null = null

export async function openRichTextEditor(payload: RichTextInitPayload): Promise<boolean> {
  richTextSession = payload
  await nativeWindows.open({
    label: 'richtext',
    route: '/richtext',
    title: payload.title,
    width: 1080,
    height: 740,
    minWidth: 820,
    minHeight: 560,
    alwaysOnTop: true,
    center: true,
    payload
  })
  return true
}

export async function submitRichText(markdown: string): Promise<void> {
  const token = richTextSession?.token ?? genId('rt')
  richTextSession = null
  void emit(EV.RichTextResult, { token, value: markdown })
  await nativeWindows.close('richtext')
}

export async function cancelRichText(): Promise<void> {
  const token = richTextSession?.token ?? genId('rt')
  richTextSession = null
  void emit(EV.RichTextResult, { token, value: null })
  await nativeWindows.close('richtext')
}

// ---------------- 屏幕标记 Overlay ----------------
type OverlaySubmitMessage = {
  kind: 'submit' | 'adjust'
  bounds: { x: number; y: number; width: number; height: number; scaleFactor: number; displayId: number }
  payload?: { rect?: Rect; point?: { x: number; y: number }; phys?: { x: number; y: number } }
  map?: Record<string, Rect>
}

async function createOverlays(payload: unknown, onlyWithBoxes?: { boxes: AdjustBox[] }): Promise<DisplayInfo[]> {
  const displays = await nativeScreen.displays()
  let list = displays.length ? displays : []
  if (onlyWithBoxes?.boxes.length) {
    const hit = list.filter((d) =>
      onlyWithBoxes.boxes.some((b) =>
        b.rect.x < d.x + d.width && b.rect.x + b.rect.w > d.x &&
        b.rect.y < d.y + d.height && b.rect.y + b.rect.h > d.y
      )
    )
    if (hit.length) list = hit
  }
  for (let i = 0; i < list.length; i++) {
    const d = list[i]
    await nativeWindows.open({
      label: `overlay-${i}`,
      route: '/overlay',
      x: d.x,
      y: d.y,
      width: d.width,
      height: d.height,
      decorations: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      center: false,
      payload: { ...(payload as object), display: d, windowLabel: `overlay-${i}` }
    })
  }
  return list
}

function closeOverlays(): Promise<void> {
  return nativeWindows.closePrefix('overlay-')
}

/** 等待 overlay 窗口回传；统一监听 submit / adjustSubmit / cancel */
function waitOverlayResult<T>(mode: 'submit' | 'adjust'): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let done = false
    const unlisteners: Array<() => void> = []
    const finish = (value: T | null): void => {
      if (done) return
      done = true
      for (const u of unlisteners) u()
      // 先关闭全部标记层再返回，避免随后的截图把选框 / 半透明遮罩一并拍进去
      void closeOverlays().finally(() => resolve(value))
    }
    void listen<OverlaySubmitMessage>(EV.OverlaySubmit, (e) => {
      if (mode !== 'submit' || !e.payload) return
      finish(e.payload as unknown as T)
    }).then((u) => unlisteners.push(u))
    void listen<{ map: Record<string, Rect>; bounds?: OverlaySubmitMessage['bounds'] }>(EV.OverlayAdjustSubmit, (e) => {
      if (mode !== 'adjust') return
      finish({ map: e.payload?.map ?? {}, bounds: e.payload?.bounds } as unknown as T)
    }).then((u) => unlisteners.push(u))
    void listen(EV.OverlayCancel, () => finish(null)).then((u) => unlisteners.push(u))
  })
}

export async function markRegion(target: { kind: RegionKind; id?: string; label?: string }): Promise<Region | null> {
  const label = target.label ?? KIND_LABEL[target.kind]
  await createOverlays({ kind: 'mark', regionKind: target.kind, label })
  const raw = await waitOverlayResult<OverlaySubmitMessage>('submit')
  if (!raw) return null
  const b = raw.bounds
  const p = raw.payload ?? {}
  let rect: Rect | null = null
  if (p.point) {
    const gx = b.x + p.point.x
    const gy = b.y + p.point.y
    rect = { x: gx - 12, y: gy - 12, w: 24, h: 24 }
  } else if (p.rect) {
    rect = { x: b.x + p.rect.x, y: b.y + p.rect.y, w: Math.max(p.rect.w, 4), h: Math.max(p.rect.h, 4) }
  }
  if (!rect) return null
  return {
    id: target.id ?? target.kind,
    kind: target.kind,
    label,
    displayId: b.displayId,
    rect,
    scaleAtMark: b.scaleFactor,
    ...(p.phys ? { phys: p.phys } : {})
  }
}

export async function adjustRegionBoxes(boxes: AdjustBox[]): Promise<Record<string, Rect> | null> {
  await createOverlays({ kind: 'adjust', boxes }, { boxes })
  const res = await waitOverlayResult<{ map: Record<string, Rect>; bounds?: OverlaySubmitMessage['bounds'] }>('adjust')
  if (!res) return null
  // overlay 回传的是窗口局部 DIP 坐标，加上所在显示器原点得到全局坐标
  const ox = res.bounds?.x ?? 0
  const oy = res.bounds?.y ?? 0
  const out: Record<string, Rect> = {}
  for (const [key, r] of Object.entries(res.map ?? {})) {
    out[key] = { x: ox + r.x, y: oy + r.y, w: Math.max(r.w, 4), h: Math.max(r.h, 4) }
  }
  return out
}

/** 富文本窗口主动截图：跨屏框选区域 → 采集为 PNG dataUrl；取消返回 null */
export async function captureScreenRegion(): Promise<{ dataUrl: string; width: number; height: number } | null> {
  await createOverlays({ kind: 'mark', regionKind: 'answer', label: '截图区域' })
  const raw = await waitOverlayResult<OverlaySubmitMessage>('submit')
  if (!raw?.payload?.rect) return null
  const b = raw.bounds
  const p = raw.payload.rect
  const rect: Rect = {
    x: b.x + p.x,
    y: b.y + p.y,
    w: Math.max(p.w, 8),
    h: Math.max(p.h, 8)
  }
  const img = await captureRegion(rect, b.displayId)
  return { dataUrl: img.toDataURL(), width: img.width, height: img.height }
}

/** 全屏截图（主显示器） */
export async function captureScreenFull(): Promise<{ dataUrl: string; width: number; height: number }> {
  const img = await captureFull()
  return { dataUrl: img.toDataURL(), width: img.width, height: img.height }
}

export { nativeOverlay }
