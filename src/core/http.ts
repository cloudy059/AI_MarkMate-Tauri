// ============================================================
// 网络适配：把 Rust 侧的 reqwest 封装成浏览器 Response 风格对象，
// 让 OpenAI / Ollama 适配器可以沿用原项目的 fetch 逻辑（含 SSE 流）。
// ============================================================
import { Channel } from '@tauri-apps/api/core'
import { call, callRaw, type HttpRequestPayload, type HttpResponse } from './bridge'

export class HttpError extends Error {
  name = 'HttpError'
}

export interface TauriResponse {
  ok: boolean
  status: number
  text(): Promise<string>
  json(): Promise<unknown>
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null
}

function reqPayload(url: string, init: RequestInit, timeoutMs: number): HttpRequestPayload {
  let body: string | null = null
  if (typeof init.body === 'string') body = init.body
  else if (init.body != null) body = String(init.body)
  const headers: Record<string, string> = {}
  const h = init.headers
  if (h instanceof Headers) h.forEach((v, k) => { headers[k] = v })
  else if (Array.isArray(h)) for (const [k, v] of h) headers[k] = String(v)
  else if (h) for (const [k, v] of Object.entries(h)) headers[k] = String(v)
  return { url, method: init.method ?? 'GET', headers, body, timeoutMs }
}

function makeResponse(status: number, bodyText: string): TauriResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => bodyText,
    json: async () => JSON.parse(bodyText),
    body: null
  }
}

/** 流式状态：Rust 侧 http_stream 的失败要在响应对象与读取过程里都能被感知 */
interface StreamState { status: number; error: string | null }

/** 流式响应的伪 ReadableStream：Rust 通过 Channel 逐行推来 SSE/NDJSON 文本 */
function makeStreamResponse(
  queue: string[],
  waitForLine: () => Promise<string | null>,
  state: StreamState,
  signal?: AbortSignal | null
): TauriResponse {
  const dec = new TextEncoder()
  const reader = {
    async read(): Promise<{ done: boolean; value?: Uint8Array }> {
      if (state.error) throw new HttpError(state.error)
      if (queue.length) {
        const line = queue.shift()!
        return { done: false, value: dec.encode(`${line}\n`) }
      }
      const line = await waitForLine()
      if (state.error) throw new HttpError(state.error)
      if (line === null || signal?.aborted) return { done: true }
      return { done: false, value: dec.encode(`${line}\n`) }
    },
    async cancel(): Promise<void> { /* Channel 由 Rust 任务自然结束 */ }
  }
  return {
    get ok(): boolean { return !state.error && state.status >= 200 && state.status < 300 },
    get status(): number { return state.status },
    text: async () => {
      if (state.error) throw new HttpError(state.error)
      return queue.join('\n')
    },
    json: async () => {
      if (state.error) throw new HttpError(state.error)
      return { data: [] }
    },
    body: { getReader: () => reader }
  }
}

/**
 * 与 window.fetch 兼容的替代品：
 *  - 普通请求 → Rust `http_request` 一次性返回 { status, body }
 *  - init.body 中带 `"stream":true` → Rust `http_stream` + Channel 逐行推送
 */
export async function tauriFetch(url: string, init: RequestInit & { timeoutMs?: number }): Promise<TauriResponse> {
  const timeoutMs = init.timeoutMs ?? 120000
  const payload = reqPayload(url, init, timeoutMs)
  const streaming = typeof payload.body === 'string' && /"stream"\s*:\s*true/.test(payload.body)

  if (!streaming) {
    if (init.signal?.aborted) throw new DOMException('请求已中止', 'AbortError')
    const res = await call<HttpResponse>('http_request', payload as unknown as Record<string, unknown>)
    if (init.signal?.aborted) throw new DOMException('请求已中止', 'AbortError')
    return makeResponse(res.status, res.body)
  }

  const queue: string[] = []
  let pending: ((line: string | null) => void) | null = null
  let finished = false
  const push = (line: string | null): void => {
    if (line === null) { finished = true; if (pending) { const p = pending; pending = null; p(null) } ; return }
    if (pending) { const p = pending; pending = null; p(line) } else queue.push(line)
  }
  const waitForLine = (): Promise<string | null> => {
    if (queue.length) return Promise.resolve(queue.shift()!)
    if (finished) return Promise.resolve(null)
    return new Promise((resolve) => { pending = resolve })
  }

  const state: StreamState = { status: 200, error: null }
  const channel = new Channel<string>()
  channel.onmessage = (line) => push(line)
  void callRaw<void>('http_stream', { payload, channel })
    .then(() => push(null))
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err)
      state.status = 0
      state.error = msg
      console.error('[http_stream]', msg)
      push(null)
    })

  return makeStreamResponse(queue, waitForLine, state, init.signal)
}

/** 供连接测试等直接调用 */
export async function httpJson<T = unknown>(url: string, init: RequestInit = {}, timeoutMs = 15000): Promise<T> {
  const res = await tauriFetch(url, { ...init, timeoutMs })
  if (!res.ok) throw new HttpError(`HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`)
  return JSON.parse(await res.text()) as T
}
