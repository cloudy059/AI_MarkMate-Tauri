/// <reference types="vite/client" />

declare module 'markdown-it-texmath' {
  import type MarkdownIt from 'markdown-it'
  interface TexMathOptions {
    engine?: unknown
    delimiters?: string
    katexOptions?: Record<string, unknown>
    macros?: Record<string, string>
  }
  const texmath: MarkdownIt.PluginSimple & ((md: MarkdownIt, options?: TexMathOptions) => void)
  export default texmath
}

declare module 'turndown-plugin-gfm' {
  import type TurndownService from 'turndown'
  export const gfm: TurndownService.Plugin
  export const tables: TurndownService.Plugin
  export const strikethrough: TurndownService.Plugin
  export const taskListItems: TurndownService.Plugin
  export const highlightedCodeBlock: TurndownService.Plugin
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}
