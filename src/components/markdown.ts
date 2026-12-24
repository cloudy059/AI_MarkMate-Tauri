// ============================================================
// Markdown 渲染：markdown-it + markdown-it-texmath + KaTeX
// GFM 表格 / 删除线 / 任务列表、行内 $...$ 与独立 $$...$$ 公式。
// 评分标准内嵌图片 stdimg://local/<rel> 通过 api.loadStandardImage 异步转 dataUrl。
// ============================================================
import MarkdownIt from 'markdown-it'
import texmath from 'markdown-it-texmath'
import katex from 'katex'
import api from '@/core/api'

export const STDIMG_PREFIX = 'stdimg://local/'

interface TexMathOptions {
  engine?: unknown
  delimiters?: string
  katexOptions?: Record<string, unknown>
}

const md = new MarkdownIt({
  html: false, // 不渲染原始 HTML，输出天然可安全 v-html
  linkify: true,
  breaks: false,
  typographer: false
})

// 数学公式：dollars 分隔符（$...$ / $$...$$），KaTeX 容错渲染
const texmathPlugin = texmath as unknown as (m: MarkdownIt, options?: TexMathOptions) => void
texmathPlugin(md, {
  engine: katex,
  delimiters: 'dollars',
  katexOptions: { throwOnError: false, errorColor: '#cc0000', strict: false }
})

// ------------------------------------------------------------
// GFM 任务列表：markdown-it 默认不带，这里在 inline 解析后改写 token
// 生成 <li class="task-list-item"><input type="checkbox" ...>
// 以便 turndown-plugin-gfm 能原样还原成 - [ ] / - [x]
// ------------------------------------------------------------
md.core.ruler.after('inline', 'gfm_task_list', (state) => {
  const tokens = state.tokens
  for (let i = 0; i < tokens.length; i++) {
    const inline = tokens[i]
    if (inline.type !== 'inline') continue
    const itemOpen = tokens[i - 1]
    if (!itemOpen || itemOpen.type !== 'list_item_open') continue
    const children = inline.children
    if (!children || !children.length || children[0].type !== 'text') continue
    const m = /^\[([ xX])\]\s+/.exec(children[0].content)
    if (!m) continue
    const checked = m[1].toLowerCase() === 'x'
    children[0].content = children[0].content.slice(m[0].length)
    const checkbox = new state.Token('html_inline', '', 0)
    checkbox.content = `<input class="md-task" type="checkbox" disabled${checked ? ' checked' : ''} aria-label="任务项"> `
    children.unshift(checkbox)
    itemOpen.attrJoin('class', 'task-list-item')
    for (let j = i - 2; j >= 0; j--) {
      if (tokens[j].type === 'list_open' && tokens[j].level < itemOpen.level) {
        tokens[j].attrJoin('class', 'contains-task-list')
        break
      }
    }
  }
})

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * 预处理：把源文本里的原始 <img src="..."> 转成 Markdown 图片语法。
 * 这样无需开启 markdown-it 的 html:true，也能显示 stdimg / data / https 图片。
 */
function preprocess(source: string): string {
  return source.replace(/<img\b([^>]*)>/gi, (all, attrs: string) => {
    const srcMatch = /\bsrc\s*=\s*(["'])([^"']+)\1/i.exec(attrs)
    if (!srcMatch) return all
    const altMatch = /\balt\s*=\s*(["'])([^"']*)\1/i.exec(attrs)
    const alt = altMatch ? altMatch[2] : ''
    return `![${alt}](${srcMatch[2]})`
  })
}

/** 同步渲染（供可视化编辑器初始化 DOM；图片仍保留 stdimg:// 源地址） */
export function markdownToHtml(source: string): string {
  if (!source || !source.trim()) return '<p><br></p>'
  try {
    return md.render(preprocess(source))
  } catch {
    return `<p>${escapeHtml(source).replace(/\n/g, '<br>')}</p>`
  }
}

const DANGEROUS_TAGS = 'script,style,iframe,object,embed,link,meta,form,button,textarea,select,base'
const SAFE_URI = /^(?:https?:|mailto:|tel:|stdimg:\/\/|data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml);|#|\/|\.\/|\.\.\/)/i

/** 二次清理：移除危险标签与事件属性、拦截危险链接协议（KaTeX 的内联 style 需保留） */
function sanitize(doc: Document): void {
  doc.querySelectorAll(DANGEROUS_TAGS).forEach((el) => el.remove())
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on') || name === 'formaction' || name === 'srcdoc') {
        el.removeAttribute(attr.name)
        continue
      }
      if ((name === 'href' || name === 'src' || name === 'xlink:href') && !SAFE_URI.test(attr.value.trim())) {
        // 相对路径 / 无协议内部链接也放行
        if (!/^[\w./#?-]+$/.test(attr.value.trim())) el.removeAttribute(attr.name)
      }
    }
  })
}

/** 把渲染结果中的 stdimg://local/<rel> 异步替换为 dataUrl */
async function replaceStdImages(doc: Document): Promise<void> {
  const imgs = Array.from(doc.querySelectorAll('img'))
  await Promise.all(
    imgs.map(async (img) => {
      const src = img.getAttribute('src') || ''
      if (!src.startsWith(STDIMG_PREFIX)) return
      const rel = decodeURIComponent(src.slice(STDIMG_PREFIX.length))
      try {
        const dataUrl = await api.loadStandardImage(rel)
        if (typeof dataUrl === 'string' && dataUrl) img.setAttribute('src', dataUrl)
        else img.replaceWith(doc.createTextNode('（图片缺失）'))
      } catch {
        img.replaceWith(doc.createTextNode('（图片加载失败）'))
      }
    })
  )
}

/**
 * 异步渲染 Markdown → 可直接 v-html 的安全 HTML。
 * 图片 src 为 stdimg:// 时经 api.loadStandardImage 转成 dataUrl；data:/https: 原样显示。
 */
export async function renderMarkdown(content: string): Promise<string> {
  if (!content || !content.trim()) {
    return '<p class="md-empty">（暂无内容，支持 Markdown、表格与 LaTeX 公式）</p>'
  }
  const html = markdownToHtml(content)
  if (typeof DOMParser === 'undefined') return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  sanitize(doc)
  await replaceStdImages(doc)
  return doc.body.innerHTML
}
