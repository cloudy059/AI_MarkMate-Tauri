// ============================================================
// 键鼠自动化：Rust (enigo + arboard) 执行点击 / 敲键 / 剪贴板粘贴
// ============================================================
import type { Region } from '@shared/types'
import { EV, emit, nativeAutomation, nativeScreen, type AutomationStatus, type DisplayInfo } from './bridge'
import { logger } from './logger'
import { sleep } from './utils'

class AutomationService {
  private status: AutomationStatus = { impl: 'none', ok: false, message: '未初始化' }
  private displays: DisplayInfo[] = []

  onStatus(cb: (s: AutomationStatus) => void): void {
    // 保留接口，UI 通过 grading 事件接收状态
    void cb
  }

  getStatus(): AutomationStatus {
    return this.status
  }

  async init(): Promise<AutomationStatus> {
    try {
      this.displays = await nativeScreen.displays()
      this.status = await nativeAutomation.calibrate()
    } catch (err) {
      this.status = { impl: 'none', ok: false, message: `自动化不可用：${String(err)}` }
    }
    logger.info({ phase: 'automation', detail: this.status.message, state: this.status.impl })
    void emit(EV.AutomationStatus, this.status)
    return this.status
  }

  private ensure(): void {
    if (!this.status.ok) throw new Error(this.status.message)
  }

  /** DIP → OS 物理坐标；点标记优先使用标记时记录的 phys */
  private async osPointFor(region: Region): Promise<{ x: number; y: number }> {
    if (region.phys) return { x: region.phys.x, y: region.phys.y }
    const cx = region.rect.x + region.rect.w / 2
    const cy = region.rect.y + region.rect.h / 2
    if (!this.displays.length) this.displays = await nativeScreen.displays()
    const d =
      this.displays.find((m) => cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height) ??
      this.displays.find((m) => m.primary) ??
      this.displays[0]
    if (!d) return { x: Math.round(cx), y: Math.round(cy) }
    // get_displays 返回的 x/y 已是「物理值 / scaleFactor」的逻辑 DIP，
    // 因此全局物理坐标 = 全局逻辑坐标 × 所在显示器的 scaleFactor。
    // 不能写成 d.x + (cx - d.x) * sf（混用逻辑原点，副屏会整体偏移）。
    return {
      x: Math.round(cx * d.scaleFactor),
      y: Math.round(cy * d.scaleFactor)
    }
  }

  async clickRegion(region: Region): Promise<void> {
    const pt = await this.osPointFor(region)
    logger.info({ phase: 'automation', detail: `点击 (${pt.x}, ${pt.y}) [${region.label}]` })
    this.ensure()
    await nativeAutomation.click(pt.x, pt.y)
    await sleep(120)
  }

  async keyTap(key: string, modifiers: Array<'ctrl' | 'alt' | 'shift' | 'meta'> = []): Promise<void> {
    this.ensure()
    await nativeAutomation.key(key, modifiers)
    await sleep(80)
  }

  async typeText(text: string): Promise<void> {
    this.ensure()
    await nativeAutomation.type(text)
    await sleep(80)
  }

  /** 粘贴文本并恢复原剪贴板；失败回退逐字符输入 */
  async pasteText(text: string): Promise<void> {
    let prev = ''
    try { prev = await nativeAutomation.readText() } catch { /* ignore */ }
    await nativeAutomation.writeText(text)
    try {
      await this.keyTap('v', ['ctrl'])
      await sleep(180)
    } finally {
      try { await nativeAutomation.writeText(prev) } catch { /* ignore */ }
    }
  }

  async fillScoreBox(region: Region, score: string): Promise<void> {
    await this.clickRegion(region)
    await sleep(150)
    try {
      await this.keyTap('a', ['ctrl'])
      await sleep(60)
      await this.pasteText(score)
    } catch (err) {
      logger.warn({ phase: 'automation', error: `粘贴失败，回退逐字符输入：${String(err)}` })
      await this.keyTap('a', ['ctrl'])
      await this.typeText(score)
    }
  }

  /** 批量填充：剪贴板只在整批结束后恢复一次 */
  async fillScoreBoxesBatch(entries: Array<{ region: Region; score: string }>): Promise<void> {
    if (!entries.length) return
    this.ensure()
    let prev = ''
    try { prev = await nativeAutomation.readText() } catch { /* ignore */ }
    try {
      for (const { region, score } of entries) {
        await this.clickRegion(region)
        await sleep(60)
        try {
          await this.keyTap('a', ['ctrl'])
          await sleep(30)
          await nativeAutomation.writeText(score)
          await this.keyTap('v', ['ctrl'])
          await sleep(120)
        } catch (err) {
          logger.warn({ phase: 'automation', error: `粘贴失败，回退逐字符输入：${String(err)}` })
          await this.keyTap('a', ['ctrl'])
          await sleep(30)
          await this.typeText(score)
          await sleep(60)
        }
      }
    } finally {
      try { await nativeAutomation.writeText(prev) } catch { /* ignore */ }
    }
  }

  async calibrate(): Promise<AutomationStatus> {
    return this.init()
  }

  async getMousePos(): Promise<{ x: number; y: number }> {
    this.ensure()
    return nativeAutomation.mousePos()
  }
}

export const automation = new AutomationService()
