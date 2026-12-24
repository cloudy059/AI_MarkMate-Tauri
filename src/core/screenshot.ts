// ============================================================
// 截屏：Rust (xcap) 采集 → WebView Canvas 做缩放 / 像素分析
// ScreenImage 等价于 Electron 的 NativeImage，供批改管道复用
// ============================================================
import type { Rect } from '@shared/types'
import { nativeScreen, type DisplayInfo } from './bridge'

export class CaptureError extends Error {}

/** 轻量图片对象：内部持有已解码的 Image 与 canvas，支持缩放与像素读取 */
export class ScreenImage {
  readonly dataUrl: string
  readonly width: number
  readonly height: number
  private el: HTMLImageElement

  private constructor(dataUrl: string, el: HTMLImageElement) {
    this.dataUrl = dataUrl
    this.el = el
    this.width = el.naturalWidth || el.width
    this.height = el.naturalHeight || el.height
  }

  static async from(dataUrl: string): Promise<ScreenImage> {
    const el = await loadImage(dataUrl)
    return new ScreenImage(dataUrl, el)
  }

  static async fromBase64(b64: string): Promise<ScreenImage> {
    return ScreenImage.from(`data:image/png;base64,${b64}`)
  }

  static async fromCaptureResult(r: { dataUrl: string; width: number; height: number }): Promise<ScreenImage> {
    return ScreenImage.from(r.dataUrl)
  }

  getSize(): { width: number; height: number } {
    return { width: this.width, height: this.height }
  }

  isEmpty(): boolean {
    return this.width <= 0 || this.height <= 0
  }

  toDataURL(): string {
    return this.dataUrl
  }

  /** 等比（或指定高）缩放；返回新的 ScreenImage */
  async resize(opts: { width?: number; height?: number }): Promise<ScreenImage> {
    const w = Math.max(1, Math.round(opts.width ?? (opts.height ? (opts.height * this.width) / this.height : this.width)))
    const h = Math.max(1, Math.round(opts.height ?? (w * this.height) / this.width))
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d')
    if (!ctx) throw new CaptureError('Canvas 2D 上下文不可用')
    ctx.drawImage(this.el, 0, 0, w, h)
    return ScreenImage.from(c.toDataURL('image/png'))
  }

  /** 灰度 / RGBA 像素，供 dHash 与墨迹占比计算 */
  async pixels(): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
    const c = document.createElement('canvas')
    c.width = this.width
    c.height = this.height
    const ctx = c.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new CaptureError('Canvas 2D 上下文不可用')
    ctx.drawImage(this.el, 0, 0)
    return { data: ctx.getImageData(0, 0, c.width, c.height).data, width: c.width, height: c.height }
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new CaptureError('图片解码失败'))
    img.src = src
  })
}

/** 截取指定 DIP 区域（Rust 负责 DPI 换算） */
export async function captureRegion(rect: Rect, displayId?: number, maxWidth?: number): Promise<ScreenImage> {
  const d = await resolveDisplay(displayId, rect)
  const r = await nativeScreen.region({
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    displayId: d,
    ...(maxWidth ? { maxWidth } : {})
  })
  if (!r?.dataUrl) throw new CaptureError('截屏失败：未返回图像数据')
  return ScreenImage.from(r.dataUrl)
}

/** 整屏截图（AI 一键定位用） */
export async function captureFull(maxWidth?: number): Promise<ScreenImage> {
  const r = await nativeScreen.full(maxWidth ? { maxWidth } : {})
  if (!r?.dataUrl) throw new CaptureError('截屏失败：未返回图像数据')
  return ScreenImage.from(r.dataUrl)
}

async function resolveDisplay(displayId?: number, rect?: Rect): Promise<number> {
  if (typeof displayId === 'number' && displayId >= 0) return displayId
  const list: DisplayInfo[] = await nativeScreen.displays()
  if (!list.length) return 0
  if (!rect) return list.find((d) => d.primary)?.id ?? list[0].id
  const cx = rect.x + rect.w / 2
  const cy = rect.y + rect.h / 2
  const hit = list.find((d) => cx >= d.x && cx < d.x + d.width && cy >= d.y && cy < d.y + d.height)
  return hit?.id ?? list.find((d) => d.primary)?.id ?? list[0].id
}
