// ============================================================
// 界面主题：主题清单 / DOM data-theme 应用 / 跨窗口配置同步
// ------------------------------------------------------------
// 主题配色定义在 src/styles/base.css 的 :root[data-theme="..."] 中
// ============================================================
import type { AppConfig } from '@shared/types'
import { configStore } from './config'

export type ThemeId = AppConfig['settings']['theme']

export interface ThemeMeta {
  id: ThemeId
  name: string
  desc: string
  /** 调色板预览（主色 / 浅底 / 点缀色） */
  swatches: [string, string, string]
}

export const THEMES: ThemeMeta[] = [
  {
    id: 'light',
    name: '春野青草',
    desc: '米白纸张 · 草绿 · 珊瑚红',
    swatches: ['#3a844a', '#e6f1dc', '#c94e48']
  },
  {
    id: 'teal',
    name: '松林珊瑚',
    desc: '深墨绿 · 珊瑚橙 · 清爽卡片',
    swatches: ['#1f5e5b', '#e3efec', '#d9714f']
  },
  {
    id: 'warm',
    name: '暖阳莓红',
    desc: '暖橙 · 莓红 · 藏蓝文字',
    swatches: ['#e87924', '#fff0df', '#b8253a']
  },
  {
    id: 'candy',
    name: '樱粉晴空',
    desc: '樱粉 · 天蓝 · 丁香紫',
    swatches: ['#e24b9b', '#ffe5f2', '#2eb6d8']
  }
]

export function applyTheme(theme: string | undefined): void {
  const id: ThemeId = THEMES.some((t) => t.id === theme) ? (theme as ThemeId) : 'light'
  document.documentElement.setAttribute('data-theme', id)
}

let started = false

/** 每个 WebView 启动时调用一次：读取当前主题并订阅跨窗口配置变更 */
export async function initTheme(): Promise<void> {
  if (started) return
  started = true
  if (!configStore.isReady()) {
    try {
      await configStore.init()
    } catch {
      /* 读取失败保持默认主题 */
    }
  }
  applyTheme(configStore.get().settings.theme)
  configStore.onChange((cfg) => applyTheme(cfg.settings.theme))
}
