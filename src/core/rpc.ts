// ============================================================
// 逻辑宿主 RPC：侧边栏窗口（常驻、隐藏不销毁）承担 Electron 主进程角色，
// 纠错 / 富文本 / Overlay 等独立窗口通过事件总线调用其中的业务函数。
// ============================================================
import { EV, emit, listen, type UnlistenFn } from './bridge'
import { genId } from './utils'

export type RpcHandler = (...args: any[]) => unknown | Promise<unknown>
export type RpcHandlers = Record<string, RpcHandler>

let handlers: RpcHandlers = {}
let isHost = false
let unlisten: UnlistenFn | null = null

interface RpcRequest { id: string; method: string; args: unknown[] }
interface RpcResult { ok: boolean; value?: unknown; error?: string }

/** 在宿主窗口注册全部业务处理器 */
export async function serveCore(hs: RpcHandlers): Promise<void> {
  handlers = hs
  isHost = true
  if (unlisten) unlisten()
  unlisten = await listen<RpcRequest>(EV.RpcRequest, async (e) => {
    const { id, method, args } = e.payload
    let result: RpcResult
    try {
      const fn = handlers[method]
      if (!fn) throw new Error(`未实现的业务方法：${method}`)
      result = { ok: true, value: await fn(...args) }
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    void emit(`${EV.RpcResult}${id}`, result)
  })
}

export function isCoreHost(): boolean {
  return isHost
}

/** 调用业务方法；宿主窗口直接本地调用，其他窗口走事件总线 */
export async function callCore<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
  if (isHost) {
    const fn = handlers[method]
    if (!fn) throw new Error(`未实现的业务方法：${method}`)
    return (await fn(...args)) as T
  }
  const id = genId('rpc')
  return new Promise<T>((resolve, reject) => {
    let un: UnlistenFn | null = null
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      un?.()
      fn()
    }
    const timer = setTimeout(() => {
      finish(() => reject(new Error(`业务调用超时：${method}`)))
    }, 300000)
    // 必须先挂好结果监听，再广播请求；否则宿主同步返回时结果会丢失
    void (async () => {
      try {
        un = await listen<RpcResult>(`${EV.RpcResult}${id}`, (e) => {
          finish(() => {
            const r = e.payload
            if (r?.ok) resolve(r.value as T)
            else reject(new Error(r?.error ?? '业务调用失败'))
          })
        })
        await emit(EV.RpcRequest, { id, method, args } satisfies RpcRequest)
      } catch (err) {
        finish(() => reject(err instanceof Error ? err : new Error(String(err))))
      }
    })()
  })
}
