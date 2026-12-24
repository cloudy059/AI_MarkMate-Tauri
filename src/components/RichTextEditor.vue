<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import katex from 'katex'
import api from '@/core/api'
import type { RichTextPastePayload } from '@shared/types'
import MarkdownView from './MarkdownView.vue'
import HandIcon from './HandIcon.vue'
import { markdownToHtml, STDIMG_PREFIX } from './markdown'
import { QUICK_TEX, READY_SNIPPETS } from './formula-snippets'

const props = withDefaults(
  defineProps<{
    /** v-model：Markdown 原文 */
    modelValue: string
    /** 当前评分标准套 id，导入 / 粘贴图片时的存放目录 */
    standardId?: string
    placeholder?: string
    /** 窄窗口改为上下布局（编辑区在上、预览在下）；默认左右并列 */
    compact?: boolean
    /** 宿主是否正在执行 AI 润色 */
    polishing?: boolean
  }>(),
  {
    standardId: '',
    placeholder: '在此输入内容，或从工具栏插入表格、公式与图片…',
    compact: false,
    polishing: false
  }
)

const emit = defineEmits<{
  (e: 'update:modelValue', v: string): void
  (e: 'save'): void
  (e: 'polish'): void
}>()

type Mode = 'visual' | 'source' | 'preview'
type DialogKind = 'link' | 'formula' | 'table' | null
type Action =
  | 'undo' | 'redo' | 'p' | 'h1' | 'h2' | 'h3'
  | 'bold' | 'italic' | 'strike' | 'clear'
  | 'ul' | 'ol' | 'task' | 'quote' | 'code' | 'codeblock' | 'hr'

// ---------------- 状态 ----------------
const mode = ref<Mode>('source')
const source = ref(props.modelValue ?? '')
const initial = ref(props.modelValue ?? '')
const htmlVersion = ref(0)
const busy = ref(false)
const dialog = ref<DialogKind>(null)
const commonOpen = ref(false)
const shotOpen = ref(false)
/** 下拉菜单浮层坐标（Teleport 到 body，避免被窗口 overflow:hidden 裁切） */
const menuPos = ref<{ left: number; top: number }>({ left: 0, top: 0 })
const ctxMenu = ref<{ x: number; y: number } | null>(null)
const ctxHasSelection = ref(false)
const notice = ref('')

const linkText = ref('')
const linkUrl = ref('https://')
const tex = ref('')
const texDisplay = ref(false)
const rows = ref(3)
const cols = ref(3)

const editorRef = ref<HTMLDivElement | null>(null)
const taRef = ref<HTMLTextAreaElement | null>(null)

let savedRange: Range | null = null
let visualEdited = false
let flashTimer: ReturnType<typeof setTimeout> | null = null
let offPaste: (() => void) | null = null
let docPasteHandler: ((e: ClipboardEvent) => void) | null = null

function unwrap<T>(r: T | { __error: string }): T {
  if (r && typeof r === 'object' && '__error' in (r as Record<string, unknown>)) {
    throw new Error(String((r as { __error: string }).__error))
  }
  return r as T
}
function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
function flash(t: string): void {
  notice.value = t
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => { notice.value = '' }, 4200)
}

function updateSource(v: string): void {
  source.value = v
  emit('update:modelValue', v)
}
watch(
  () => props.modelValue,
  (v) => { if (typeof v === 'string' && v !== source.value) source.value = v }
)

const charCount = computed(() => source.value.replace(/\s/g, '').length)
const changed = computed(() => source.value !== initial.value)
const modeLabel = computed(() =>
  mode.value === 'visual' ? '可视化编辑' : mode.value === 'source' ? 'Markdown 源码' : '渲染预览'
)
const formulaPreview = computed(() => {
  const t = tex.value.trim()
  if (!t) return ''
  return texDisplay.value ? `$$\n${t}\n$$` : `$${t}$`
})

// ------------------------------------------------------------
// Markdown ⇄ HTML（可视化模式用 turndown 把编辑后的 DOM 转回 Markdown）
// ------------------------------------------------------------
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

let turndown: TurndownService | null = null
function getTurndown(): TurndownService {
  if (turndown) return turndown
  const t = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
    strongDelimiter: '**',
    hr: '---'
  })
  t.use(gfm)
  t.addRule('strikethroughDouble', {
    filter: (node) => ['DEL', 'S', 'STRIKE'].includes(node.nodeName),
    replacement: (content) => `~~${content}~~`
  })
  t.addRule('katex', {
    filter: (node) => {
      const el = node as HTMLElement
      return Boolean(el.classList && (el.classList.contains('katex-display') || el.classList.contains('katex')))
    },
    replacement: (_content, node) => {
      const el = node as HTMLElement
      const t2 = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim() ?? ''
      if (!t2) return ''
      return el.classList.contains('katex-display') ? `\n\n$$\n${t2}\n$$\n\n` : `$${t2}$`
    }
  })
  t.addRule('rteMath', {
    filter: (node) => Boolean((node as HTMLElement).classList?.contains('rte-math')),
    replacement: (_content, node) => {
      const el = node as HTMLElement
      const t2 = el.getAttribute('data-tex') || ''
      if (!t2) return ''
      return el.getAttribute('data-display') === 'true' ? `\n\n$$\n${t2}\n$$\n\n` : `$${t2}$`
    }
  })
  t.addRule('localImage', {
    filter: (node) => {
      const el = node as HTMLElement
      return (
        el.nodeName === 'IMG' &&
        (el.hasAttribute?.('data-stdimg') || (el.getAttribute?.('src') ?? '').startsWith(STDIMG_PREFIX))
      )
    },
    replacement: (_content, node) => {
      const el = node as HTMLElement
      const src = el.getAttribute('data-stdimg') || el.getAttribute('src') || ''
      return `![${el.getAttribute('alt') || ''}](${src})`
    }
  })
  turndown = t
  return t
}

function restoreMathEscapes(md: string): string {
  return md
    .replace(/(\$\$[\s\S]*?\$\$|\$[^$\n]*?\$)/g, (m) => m.replace(/\\([*_`\[\]])/g, '$1'))
    .replace(/^(\s*)([-*+]|\d+\.)\s{2,}(?=\S)/gm, '$1$2 ')
    .replace(/^(\s*- \[[ xX]\])\s{2,}(?=\S)/gm, '$1 ')
}
function htmlToMarkdown(html: string): string {
  if (!html || !html.trim()) return ''
  const md = getTurndown().turndown(html)
  return restoreMathEscapes(md).replace(/\n{3,}/g, '\n\n').trim()
}

/** 可视化 DOM 增强：公式不可编辑、内嵌 stdimg 图片换成本地 dataURL 显示 */
function enhanceEditorDom(root: HTMLElement | null): void {
  if (!root) return
  root.querySelectorAll<HTMLElement>('.katex, .katex-display').forEach((el) => {
    el.setAttribute('contenteditable', 'false')
  })
  root.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
    const src = img.getAttribute('src') || ''
    if (!src.startsWith(STDIMG_PREFIX)) return
    const rel = decodeURIComponent(src.slice(STDIMG_PREFIX.length))
    img.setAttribute('data-stdimg', src)
    void api
      .loadStandardImage(rel)
      .then((r) => { if (typeof r === 'string' && r && img.isConnected) img.src = r })
      .catch(() => { /* 图片缺失时保留占位 */ })
  })
}

function tableHtml(r: number, c: number): string {
  const head = Array.from({ length: c }, (_, i) => `<th>列 ${i + 1}</th>`).join('')
  const body = Array.from({ length: r }, () => `<tr>${Array.from({ length: c }, () => '<td>&nbsp;</td>').join('')}</tr>`).join('')
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table><p><br></p>`
}
function tableMarkdown(r: number, c: number): string {
  const head = `| ${Array.from({ length: c }, (_, i) => `列 ${i + 1}`).join(' | ')} |`
  const sep = `| ${Array.from({ length: c }, () => '---').join(' | ')} |`
  const body = Array.from({ length: r }, () => `| ${Array.from({ length: c }, () => '　').join(' | ')} |`).join('\n')
  return `${head}\n${sep}\n${body}`
}

// ---------------- 光标 / DOM 同步 ----------------
function captureSelection(): void {
  const sel = window.getSelection()
  if (sel && sel.rangeCount && editorRef.value?.contains(sel.anchorNode)) {
    savedRange = sel.getRangeAt(0).cloneRange()
  }
}
function restoreSelection(): void {
  const sel = window.getSelection()
  if (sel && savedRange && editorRef.value?.contains(savedRange.commonAncestorContainer)) {
    sel.removeAllRanges()
    sel.addRange(savedRange)
  }
}
function syncFromDom(): void {
  if (!editorRef.value) return
  updateSource(htmlToMarkdown(editorRef.value.innerHTML))
}
function exec(cmd: string, arg?: string): void {
  const el = editorRef.value
  if (!el) return
  el.focus()
  restoreSelection()
  document.execCommand('styleWithCSS', false, 'false')
  document.execCommand(cmd, false, arg)
  visualEdited = true
  syncFromDom()
  captureSelection()
}

function sourceInsert(text: string): void {
  const ta = taRef.value
  const cur = source.value
  const start = ta?.selectionStart ?? cur.length
  const end = ta?.selectionEnd ?? cur.length
  updateSource(cur.slice(0, start) + text + cur.slice(end))
  requestAnimationFrame(() => {
    ta?.focus()
    ta?.setSelectionRange(start + text.length, start + text.length)
  })
}
function sourceWrap(before: string, after: string, sample: string): void {
  const ta = taRef.value
  const cur = source.value
  const start = ta?.selectionStart ?? cur.length
  const end = ta?.selectionEnd ?? cur.length
  const picked = cur.slice(start, end)
  const inner = picked || sample
  updateSource(cur.slice(0, start) + before + inner + after + cur.slice(end))
  requestAnimationFrame(() => {
    ta?.focus()
    if (picked) ta?.setSelectionRange(start, start + before.length + inner.length + after.length)
    else ta?.setSelectionRange(start + before.length, start + before.length + inner.length)
  })
}
function sourcePrefixLines(prefix: string): void {
  const ta = taRef.value
  const cur = source.value
  const start = ta?.selectionStart ?? 0
  const end = ta?.selectionEnd ?? 0
  const lineStart = cur.lastIndexOf('\n', Math.max(0, start - 1)) + 1
  const foundEnd = cur.indexOf('\n', end)
  const lineEnd = foundEnd < 0 ? cur.length : foundEnd
  const block = cur.slice(lineStart, lineEnd)
  const out = block
    .split('\n')
    .map((l) => prefix + l.replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+|- \[[ xX]\]\s+)/, ''))
    .join('\n')
  updateSource(cur.slice(0, lineStart) + out + cur.slice(lineEnd))
  requestAnimationFrame(() => {
    ta?.focus()
    ta?.setSelectionRange(lineStart, lineStart + out.length)
  })
}

/** 在当前光标处插入一段 Markdown（可视化模式自动转 HTML） */
function insertMarkdown(block: string): void {
  if (mode.value === 'visual') {
    exec('insertHTML', markdownToHtml(block) + '<p><br></p>')
    enhanceEditorDom(editorRef.value)
  } else if (mode.value === 'source') {
    sourceInsert(block)
  } else {
    switchMode('visual')
    window.setTimeout(() => insertMarkdown(block), 0)
  }
}
function insertSnippet(block: string): void {
  commonOpen.value = false
  insertMarkdown(block)
}

/** 纯文本插入（外部粘贴指令 / 右键「粘贴文本」） */
function insertPlainText(text: string): void {
  if (mode.value === 'preview') {
    switchMode('visual')
    window.setTimeout(() => insertPlainText(text), 0)
    return
  }
  if (mode.value === 'source') {
    sourceInsert(text)
    return
  }
  const el = editorRef.value
  if (!el) return
  el.focus()
  restoreSelection()
  const sel = window.getSelection()
  if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) {
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    sel?.removeAllRanges()
    sel?.addRange(range)
  }
  document.execCommand('insertText', false, text)
  visualEdited = true
  syncFromDom()
  captureSelection()
}

// ---------------- 工具栏动作 ----------------
function runVisual(a: Action): void {
  switch (a) {
    case 'undo': exec('undo'); break
    case 'redo': exec('redo'); break
    case 'p': exec('formatBlock', 'p'); break
    case 'h1': exec('formatBlock', 'h1'); break
    case 'h2': exec('formatBlock', 'h2'); break
    case 'h3': exec('formatBlock', 'h3'); break
    case 'bold': exec('bold'); break
    case 'italic': exec('italic'); break
    case 'strike': exec('strikeThrough'); break
    case 'clear': exec('removeFormat'); break
    case 'ul': exec('insertUnorderedList'); break
    case 'ol': exec('insertOrderedList'); break
    case 'task':
      exec('insertHTML', '<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox"> 待办事项</li></ul><p><br></p>')
      break
    case 'quote': exec('formatBlock', 'blockquote'); break
    case 'code': exec('insertHTML', `<code>${escapeHtml(window.getSelection()?.toString() || '代码')}</code>`); break
    case 'codeblock':
      exec('insertHTML', `<pre><code>${escapeHtml(window.getSelection()?.toString() || '// 代码')}</code></pre><p><br></p>`)
      break
    case 'hr': exec('insertHorizontalRule'); break
    default: break
  }
}
function runSource(a: Action): void {
  switch (a) {
    case 'undo': document.execCommand('undo'); break
    case 'redo': document.execCommand('redo'); break
    case 'p': sourcePrefixLines(''); break
    case 'h1': sourcePrefixLines('# '); break
    case 'h2': sourcePrefixLines('## '); break
    case 'h3': sourcePrefixLines('### '); break
    case 'bold': sourceWrap('**', '**', '加粗文字'); break
    case 'italic': sourceWrap('*', '*', '斜体文字'); break
    case 'strike': sourceWrap('~~', '~~', '删除线'); break
    case 'clear': {
      const ta = taRef.value
      const cur = source.value
      const start = ta?.selectionStart ?? 0
      const end = ta?.selectionEnd ?? 0
      const cleaned = cur.slice(start, end).replace(/[*_~`]/g, '')
      updateSource(cur.slice(0, start) + cleaned + cur.slice(end))
      break
    }
    case 'ul': sourcePrefixLines('- '); break
    case 'ol': sourcePrefixLines('1. '); break
    case 'task': sourcePrefixLines('- [ ] '); break
    case 'quote': sourcePrefixLines('> '); break
    case 'code': sourceWrap('`', '`', '代码'); break
    case 'codeblock': sourceWrap('\n```\n', '\n```\n', '代码内容'); break
    case 'hr': sourceInsert('\n\n---\n\n'); break
    default: break
  }
}
function run(a: Action): void {
  if (mode.value === 'preview') {
    switchMode('visual')
    window.setTimeout(() => run(a), 0)
    return
  }
  if (mode.value === 'source') runSource(a)
  else runVisual(a)
}
function switchMode(next: Mode): void {
  if (next === mode.value) return
  if (mode.value === 'visual' && visualEdited && editorRef.value) syncFromDom()
  mode.value = next
  if (next === 'visual') htmlVersion.value++
  else savedRange = null
}
function onHeadingChange(e: Event): void {
  const sel = e.target as HTMLSelectElement
  const v = sel.value as Action
  if (v) run(v)
  sel.value = ''
}

// ---------------- 图片：导入 / 截图 AI 识别 / 仅粘贴图片 ----------------
async function readClipboardDataUrl(): Promise<string | null> {
  try {
    const clip = await api.readClipboardImage()
    return clip?.dataUrl ?? null
  } catch {
    return null
  }
}

async function handleImageData(dataUrl: string, label: string, kind: 'ocr' | 'image'): Promise<void> {
  if (busy.value) return
  busy.value = true
  flash(kind === 'ocr' ? '正在识别截图…' : '正在保存图片…')
  try {
    if (kind === 'ocr') {
      let text = ''
      let ocrErr = ''
      try {
        text = unwrap(await api.imageToMarkdown(dataUrl)).trim()
      } catch (err) {
        ocrErr = errMsg(err)
      }
      if (text) {
        // 识别成功：只写入文字，不保存也不插入原图
        insertMarkdown(text)
        flash('截图已识别为文字并插入')
        return
      }
      // 识别失败 / 无文字：退回插入原图兜底，避免截图内容完全丢失
      const rel = unwrap(await api.saveStandardImage(dataUrl))
      insertMarkdown(`![${label}](${STDIMG_PREFIX}${rel})`)
      flash(
        ocrErr
          ? `文字识别失败，已改为插入原图：${ocrErr}`
          : '未识别到文字，已改为插入原图；如只需图片请选择「仅粘贴图片」'
      )
      return
    }
    const rel = unwrap(await api.saveStandardImage(dataUrl))
    insertMarkdown(`![${label}](${STDIMG_PREFIX}${rel})`)
    flash('已粘贴图片')
  } catch (err) {
    flash(errMsg(err))
  } finally {
    busy.value = false
  }
}

async function importImage(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const paths = await api.addStandardImage(props.standardId)
    for (const rel of paths) insertMarkdown(`![图片](${STDIMG_PREFIX}${rel})`)
    if (paths.length) flash(`已插入 ${paths.length} 张图片`)
  } catch (err) {
    flash(errMsg(err))
  } finally {
    busy.value = false
  }
}

/** 主动屏幕截图：在屏幕上框选区域或截取全屏，再按选择 AI 识别或插入原图 */
async function doScreenshot(kind: 'region' | 'full', target: 'ocr' | 'image'): Promise<void> {
  shotOpen.value = false
  if (busy.value) return
  busy.value = true
  flash(kind === 'region' ? '请在屏幕上按住左键框选截图区域…' : '正在截取全屏…')
  let dataUrl: string | null = null
  try {
    const shot = await api.captureScreen(kind)
    dataUrl = shot?.dataUrl ?? null
  } catch (err) {
    flash(errMsg(err))
    return
  } finally {
    busy.value = false
  }
  if (!dataUrl) {
    flash('已取消截图')
    return
  }
  await handleImageData(dataUrl, kind === 'region' ? '框选截图' : '全屏截图', target)
}

function onDrop(e: DragEvent): void {
  const file = Array.from(e.dataTransfer?.files ?? []).find((f) => f.type.startsWith('image/'))
  if (!file) return
  e.preventDefault()
  const reader = new FileReader()
  reader.onload = () => void handleImageData(String(reader.result), '拖入图片', 'image')
  reader.readAsDataURL(file)
}
function onDragOver(e: DragEvent): void { e.preventDefault() }

function onContextMenu(e: MouseEvent): void {
  e.preventDefault()
  const ta = taRef.value
  ctxHasSelection.value = mode.value === 'source'
    ? Boolean(ta && ta.selectionStart !== ta.selectionEnd)
    : Boolean(window.getSelection()?.toString())
  ctxMenu.value = { x: e.clientX, y: e.clientY }
}

/** 右键菜单：复制 / 剪切 / 全选 / 撤销重做，兼容源码框与可视化编辑区 */
function focusActiveEditor(): void {
  if (mode.value === 'source') taRef.value?.focus()
  else editorRef.value?.focus()
}
function ctxCopy(): void {
  ctxMenu.value = null
  focusActiveEditor()
  document.execCommand('copy')
  flash('已复制到剪贴板')
}
function ctxCut(): void {
  ctxMenu.value = null
  focusActiveEditor()
  document.execCommand('cut')
  const ta = taRef.value
  if (mode.value === 'source' && ta) updateSource(ta.value)
  flash('已剪切到剪贴板')
}
function ctxSelectAll(): void {
  ctxMenu.value = null
  if (mode.value === 'source') {
    taRef.value?.focus()
    taRef.value?.select()
    return
  }
  const el = editorRef.value
  if (!el) return
  el.focus()
  const range = document.createRange()
  range.selectNodeContents(el)
  const sel = window.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}
function ctxUndo(): void {
  ctxMenu.value = null
  focusActiveEditor()
  document.execCommand('undo')
  if (mode.value !== 'source') syncFromDom()
}
function ctxRedo(): void {
  ctxMenu.value = null
  focusActiveEditor()
  document.execCommand('redo')
  if (mode.value !== 'source') syncFromDom()
}

async function ctxPasteText(): Promise<void> {
  ctxMenu.value = null
  try {
    const text = await navigator.clipboard.readText()
    if (text) insertPlainText(text)
    else flash('剪贴板中没有文本，可用 Ctrl+V 粘贴')
  } catch {
    flash('无法读取剪贴板文本，请使用 Ctrl+V 粘贴')
  }
}
async function ctxPasteImage(): Promise<void> {
  ctxMenu.value = null
  const clip = await readClipboardDataUrl()
  if (!clip) { flash('剪贴板中没有图片'); return }
  await handleImageData(clip, '粘贴截图', 'image')
}
async function ctxPasteOcr(): Promise<void> {
  ctxMenu.value = null
  const clip = await readClipboardDataUrl()
  if (!clip) { flash('剪贴板中没有图片'); return }
  await handleImageData(clip, '粘贴截图', 'ocr')
}

// ---------------- 插入对话框 ----------------
function insertLink(): void {
  const text = linkText.value.trim() || linkUrl.value.trim()
  const url = linkUrl.value.trim()
  if (!url) return
  if (mode.value === 'visual') {
    if (window.getSelection()?.toString()) exec('createLink', url)
    else exec('insertHTML', `<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>`)
  } else {
    sourceInsert(`[${text}](${url})`)
  }
  dialog.value = null
}
function appendQuickTex(t: string): void {
  tex.value = tex.value.trim() ? `${tex.value.trim()} ${t}` : t
}
function insertFormula(): void {
  const t = tex.value.trim()
  if (!t) return
  if (mode.value === 'visual') {
    const html = `<span class="rte-math" data-tex="${escapeHtml(t)}" data-display="${texDisplay.value}" contenteditable="false">${katex.renderToString(t, { throwOnError: false, displayMode: texDisplay.value })}</span>`
    exec('insertHTML', `${html}<p><br></p>`)
    enhanceEditorDom(editorRef.value)
  } else {
    sourceInsert(texDisplay.value ? `\n\n$$\n${t}\n$$\n\n` : `$${t}$`)
  }
  dialog.value = null
  tex.value = ''
}
function insertTable(): void {
  const r = Math.min(Math.max(rows.value, 1), 12)
  const c = Math.min(Math.max(cols.value, 1), 8)
  if (mode.value === 'visual') exec('insertHTML', tableHtml(r, c))
  else sourceInsert(`\n\n${tableMarkdown(r, c)}\n\n`)
  dialog.value = null
}

// ---------------- 快捷键 / 输入事件 ----------------
function onKeyDown(e: KeyboardEvent): void {
  const mod = e.ctrlKey || e.metaKey
  if (!mod) return
  const k = e.key.toLowerCase()
  if (k === 's') { e.preventDefault(); emit('save'); return }
  if (k === 'b') { e.preventDefault(); run('bold') }
  else if (k === 'i') { e.preventDefault(); run('italic') }
  else if (k === 'm') { e.preventDefault(); dialog.value = 'formula' }
  else if (k === 'k') { e.preventDefault(); dialog.value = 'link' }
}
function onSourceKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Tab') {
    e.preventDefault()
    sourceInsert('  ')
    return
  }
  if (e.key === 'Enter') {
    const ta = e.currentTarget as HTMLTextAreaElement
    const cur = source.value
    const pos = ta.selectionStart
    const lineStart = cur.lastIndexOf('\n', pos - 1) + 1
    const line = cur.slice(lineStart, pos)
    const m = line.match(/^(\s*)(?:(\d+)\. |- \[[ xX]\] |[-*+] )/)
    if (m) {
      e.preventDefault()
      const marker = m[2] ? `${Number(m[2]) + 1}. ` : line.includes('- [') ? '- [ ] ' : m[0].slice(m[1].length)
      sourceInsert(`\n${m[1]}${marker}`)
    }
  }
}
function onVisualInput(): void {
  visualEdited = true
  syncFromDom()
  captureSelection()
}
function onSourceInput(e: Event): void {
  updateSource((e.target as HTMLTextAreaElement).value)
}

// ---------------- 外部接口 ----------------
function insertAtCursor(text: string): void { insertPlainText(text) }
function insertMarkdownAtCursor(text: string): void { insertMarkdown(text) }
function focus(): void {
  if (mode.value === 'visual') editorRef.value?.focus()
  else if (mode.value === 'source') taRef.value?.focus()
}
function getValue(): string { return source.value }
/** 保存前把可视化 DOM 的最新改动同步回 Markdown */
function flush(): string {
  if (mode.value === 'visual' && visualEdited && editorRef.value) syncFromDom()
  return source.value
}
defineExpose({ insertAtCursor, insertMarkdownAtCursor, focus, getValue, flush })

// ---------------- 生命周期 ----------------
watch(htmlVersion, async () => {
  if (mode.value !== 'visual') return
  await nextTick()
  const el = editorRef.value
  if (!el) return
  el.innerHTML = markdownToHtml(source.value)
  enhanceEditorDom(el)
  savedRange = null
  visualEdited = false
})

function closeCtx(): void { ctxMenu.value = null }
function closeMenus(): void { commonOpen.value = false; shotOpen.value = false }

/** 以按钮位置计算浮层坐标，保证在最小窗口下也完整落在可视区域内 */
function toggleMenu(which: 'common' | 'shot', e: MouseEvent): void {
  e.stopPropagation()
  const isOpen = which === 'common' ? commonOpen.value : shotOpen.value
  closeMenus()
  if (isOpen) return
  const btn = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const width = which === 'shot' ? 340 : 330
  const height = which === 'shot' ? 54 : 230
  const vw = window.innerWidth
  const vh = window.innerHeight
  const left = Math.min(Math.max(8, btn.right - width), Math.max(8, vw - width - 8))
  let top = btn.bottom + 6
  if (top + height > vh - 8) {
    const above = btn.top - height - 6
    top = above >= 8 ? above : Math.max(8, Math.min(btn.bottom + 6, vh - height - 8))
  }
  menuPos.value = { left, top }
  if (which === 'common') commonOpen.value = true
  else shotOpen.value = true
}

onMounted(() => {
  // 外部（右键菜单 / dispatchRichTextPaste）广播的粘贴指令
  offPaste = api.onRichTextPaste((p: RichTextPastePayload) => {
    if (p.kind === 'text') insertPlainText(p.text)
    else void handleImageData(p.dataUrl, '粘贴截图', p.kind === 'image' ? 'image' : 'ocr')
  })
  // Ctrl+V 截图：AI 识别为文字后只插入文字，不再附原图；纯文本走编辑区默认粘贴
  docPasteHandler = (e: ClipboardEvent): void => {
    const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.type.startsWith('image/'))
    if (!item) return
    e.preventDefault()
    const file = item.getAsFile()
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => void handleImageData(String(reader.result), '粘贴截图', 'ocr')
    reader.readAsDataURL(file)
  }
  document.addEventListener('paste', docPasteHandler)
  document.addEventListener('click', closeCtx)
  document.addEventListener('click', closeMenus)
  htmlVersion.value++
})

onUnmounted(() => {
  offPaste?.()
  if (docPasteHandler) document.removeEventListener('paste', docPasteHandler)
  document.removeEventListener('click', closeCtx)
  document.removeEventListener('click', closeMenus)
  if (flashTimer) clearTimeout(flashTimer)
})

const dialogTitle = computed(() =>
  dialog.value === 'link' ? '插入链接' : dialog.value === 'formula' ? '插入 LaTeX 公式' : '插入表格'
)
</script>

<template>
  <div class="rte" :class="{ 'rte--compact': props.compact }" @keydown="onKeyDown">
    <!-- 通栏工具栏 -->
    <div class="rte-toolbar" @contextmenu.prevent="onContextMenu">
      <button class="rte-tb" title="撤销 (Ctrl+Z)" @mousedown.prevent @click="run('undo')">↶</button>
      <button class="rte-tb" title="重做 (Ctrl+Y)" @mousedown.prevent @click="run('redo')">↷</button>
      <span class="rte-sep"></span>
      <select class="rte-select" title="标题" @mousedown.prevent @change="onHeadingChange">
        <option value="">标题 ▾</option>
        <option value="p">正文</option>
        <option value="h1">一级标题 H1</option>
        <option value="h2">二级标题 H2</option>
        <option value="h3">三级标题 H3</option>
      </select>
      <button class="rte-tb rte-tb--b" title="加粗 (Ctrl+B)" @mousedown.prevent @click="run('bold')">B</button>
      <button class="rte-tb rte-tb--i" title="斜体 (Ctrl+I)" @mousedown.prevent @click="run('italic')">I</button>
      <button class="rte-tb rte-tb--s" title="删除线" @mousedown.prevent @click="run('strike')">S</button>
      <button class="rte-tb" title="清除格式" @mousedown.prevent @click="run('clear')">⌫</button>
      <span class="rte-sep"></span>
      <button class="rte-tb" title="无序列表" @mousedown.prevent @click="run('ul')">≡</button>
      <button class="rte-tb" title="有序列表" @mousedown.prevent @click="run('ol')">1.</button>
      <button class="rte-tb" title="任务列表" @mousedown.prevent @click="run('task')">☑</button>
      <button class="rte-tb" title="引用" @mousedown.prevent @click="run('quote')">❝</button>
      <button class="rte-tb" title="行内代码" @mousedown.prevent @click="run('code')">&lt;/&gt;</button>
      <button class="rte-tb" title="代码块" @mousedown.prevent @click="run('codeblock')">{ }</button>
      <span class="rte-sep"></span>
      <button class="rte-tb" title="插入表格" @mousedown.prevent @click="dialog = 'table'">▦</button>
      <button class="rte-tb" title="插入链接 (Ctrl+K)" @mousedown.prevent @click="dialog = 'link'">🔗</button>
      <button class="rte-tb" title="插入 LaTeX 公式 (Ctrl+M)" @mousedown.prevent @click="dialog = 'formula'">∑</button>
      <button
        class="rte-tb rte-tb--wide"
        title="AI 润色当前内容（保留原意与公式）"
        :disabled="props.polishing"
        @mousedown.prevent
        @click="emit('polish')"
      >{{ props.polishing ? '润色中…' : '✦ AI润色' }}</button>
      <div class="rte-dropdown" @click.stop>
        <button class="rte-tb rte-tb--wide" title="常用速插" @mousedown.prevent @click="toggleMenu('common', $event)">常用 ▾</button>
        <Teleport to="body">
          <div
            v-if="commonOpen"
            class="rte-dropdown__menu rte-dropdown__menu--floating"
            :style="{ left: `${menuPos.left}px`, top: `${menuPos.top}px` }"
            @click.stop
          >
            <button v-for="s in READY_SNIPPETS" :key="s.label" :title="s.tex" @click="insertSnippet(s.tex)">{{ s.label }}</button>
          </div>
        </Teleport>
      </div>
      <button class="rte-tb" title="分割线" @mousedown.prevent @click="run('hr')">—</button>
      <button class="rte-tb" title="导入本地图片" :disabled="busy" @mousedown.prevent @click="importImage">🖼</button>
      <div class="rte-dropdown" @click.stop>
        <button
          class="rte-tb rte-tb--wide"
          title="屏幕截图：框选区域，AI 识别文字或插入原图"
          :disabled="busy"
          @mousedown.prevent
          @click="toggleMenu('shot', $event)"
        ><HandIcon name="camera" :size="13" /> 截图 ▾</button>
        <Teleport to="body">
          <div
            v-if="shotOpen"
            class="rte-dropdown__menu rte-dropdown__menu--shot rte-dropdown__menu--floating"
            :style="{ left: `${menuPos.left}px`, top: `${menuPos.top}px` }"
            @click.stop
          >
            <button :disabled="busy" @click="doScreenshot('region', 'ocr')">框选截图 · AI识别文字</button>
            <button :disabled="busy" @click="doScreenshot('region', 'image')">框选截图 · 插入原图</button>
          </div>
        </Teleport>
      </div>
      <span class="spacer"></span>
    </div>

    <!-- 编辑区 + 实时预览：默认左右并列，compact 时上下 -->
    <div
      class="rte-body"
      :class="props.compact ? 'rte-body--col' : 'rte-body--row'"
      @drop="onDrop"
      @dragover="onDragOver"
      @contextmenu.prevent="onContextMenu"
    >
      <div class="rte-edit-pane">
        <textarea
          ref="taRef"
          class="rte-source"
          spellcheck="false"
          :value="source"
          :placeholder="props.placeholder"
          @input="onSourceInput"
          @keydown="onSourceKeyDown"
        ></textarea>
      </div>
      <div class="rte-preview-pane">
        <div class="rte-preview-label">实时预览</div>
        <MarkdownView :content="source" />
      </div>
    </div>

    <!-- 状态栏 -->
    <div class="rte-status">
      <span class="muted small">{{ charCount }} 字 · {{ modeLabel }}<span v-if="changed"> · 未保存</span></span>
      <span class="muted small">Ctrl+B 加粗 · Ctrl+I 斜体 · Ctrl+M 公式 · 右键复制/剪切/粘贴 · 截图 / Ctrl+V 识别为文字</span>
      <span v-if="notice" class="rte-notice">{{ notice }}</span>
    </div>

    <!-- 编辑区自定义右键菜单 -->
    <div v-if="ctxMenu" class="rte-ctx" :style="{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }" @click.stop>
      <button @click="ctxUndo">撤销</button>
      <button @click="ctxRedo">重做</button>
      <span class="rte-ctx__sep"></span>
      <button :disabled="!ctxHasSelection" @click="ctxCopy">复制</button>
      <button :disabled="!ctxHasSelection" @click="ctxCut">剪切</button>
      <button @click="ctxSelectAll">全选</button>
      <span class="rte-ctx__sep"></span>
      <button @click="ctxPasteText">粘贴文本</button>
      <button :disabled="busy" @click="ctxPasteImage">仅粘贴图片</button>
      <button :disabled="busy" @click="ctxPasteOcr">AI识别粘贴</button>
      <span class="rte-ctx__sep"></span>
      <button @click="ctxMenu = null">取消</button>
    </div>

    <!-- 插入对话框：链接 / 公式 / 表格 -->
    <div v-if="dialog" class="rte-modal-mask" @click.self="dialog = null">
      <div class="rte-modal">
        <div class="rte-modal__head">
          <span class="card__title">{{ dialogTitle }}</span>
          <button class="icon-btn" title="关闭" @click="dialog = null"><HandIcon name="close" :size="15" /></button>
        </div>
        <div class="rte-modal__body">
          <template v-if="dialog === 'link'">
            <label class="label">显示文字</label>
            <input v-model="linkText" class="input" placeholder="留空则使用链接地址" />
            <label class="label" style="margin-top: 8px">链接地址</label>
            <input v-model="linkUrl" class="input" placeholder="https://…" />
          </template>

          <template v-else-if="dialog === 'formula'">
            <div class="row">
              <button class="btn btn--sm" :class="{ 'btn--primary': !texDisplay }" @click="texDisplay = false">行内公式 $...$</button>
              <button class="btn btn--sm" :class="{ 'btn--primary': texDisplay }" @click="texDisplay = true">独立公式 $$...$$</button>
            </div>
            <textarea
              v-model="tex"
              class="textarea rte-tex"
              rows="4"
              placeholder="例：\frac{-b \pm \sqrt{b^2-4ac}}{2a}"
              @keydown="(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') insertFormula() }"
            ></textarea>
            <div class="muted small" style="margin-top: 8px">快捷填入（12 个）：</div>
            <div class="rte-quick-grid">
              <button v-for="q in QUICK_TEX" :key="q.label" class="btn btn--sm" :title="q.tex" @click="appendQuickTex(q.tex)">{{ q.label }}</button>
            </div>
            <div v-if="formulaPreview" class="rte-formula-preview">
              <MarkdownView :content="formulaPreview" />
            </div>
          </template>

          <template v-else>
            <div class="row">
              <div class="field">
                <label class="label">行数</label>
                <input v-model.number="rows" class="input" type="number" min="1" max="12" />
              </div>
              <div class="field">
                <label class="label">列数</label>
                <input v-model.number="cols" class="input" type="number" min="1" max="8" />
              </div>
            </div>
          </template>
        </div>
        <div class="rte-modal__foot">
          <button class="btn" @click="dialog = null">取消</button>
          <button
            v-if="dialog === 'link'"
            class="btn btn--primary"
            :disabled="!linkUrl.trim()"
            @click="insertLink"
          >插入</button>
          <button
            v-else-if="dialog === 'formula'"
            class="btn btn--primary"
            :disabled="!tex.trim()"
            @click="insertFormula"
          >插入</button>
          <button v-else class="btn btn--primary" @click="insertTable">插入</button>
        </div>
      </div>
    </div>
  </div>
</template>
