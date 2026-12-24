// ============================================================
// 全链路日志：JSONL 按天分文件，落盘与 30 天清理由 Rust 完成
// ============================================================
import type { LogEntry } from '@shared/types'
import { nativeFs } from './bridge'
import { genId } from './utils'

type LogInput = Partial<Omit<LogEntry, 'ts' | 'sessionId'>> & { phase: string }

class Logger {
  sessionId = genId('sess')

  init(): void {
    /* Rust 启动时已创建 logs 目录并清理过期存档 */
  }

  newSession(): string {
    this.sessionId = genId('sess')
    return this.sessionId
  }

  log(input: LogInput): void {
    const entry: LogEntry = {
      ts: Date.now(),
      level: input.level ?? 'info',
      sessionId: this.sessionId,
      seq: input.seq ?? 0,
      ...input
    }
    void nativeFs.logsAppend(entry).catch((err) => console.error('[logger] 写入失败', err))
  }

  info(input: LogInput): void {
    this.log({ ...input, level: 'info' })
  }
  warn(input: LogInput): void {
    this.log({ ...input, level: 'warn' })
  }
  error(input: LogInput): void {
    this.log({ ...input, level: 'error' })
  }

  async query(date?: string, sessionId?: string, level?: LogEntry['level']): Promise<LogEntry[]> {
    const list = await nativeFs.logsQuery({ date, sessionId })
    return level ? list.filter((e) => e.level === level) : list
  }

  listDates(): Promise<string[]> {
    return nativeFs.logsDates()
  }

  openFolder(): Promise<string> {
    return nativeFs.logsOpenFolder().then(() => '')
  }

  saveCapture(standardIndex: number, sessionId: string, seq: number, dataUrl: string): void {
    void nativeFs.captureSave(standardIndex, sessionId, seq, dataUrl)
  }

  capturePath(standardIndex: number, sessionId: string, seq: number): string {
    // 仅供兼容旧逻辑；实际路径由 Rust 侧管理
    return `grading-data/standard-${standardIndex}/captures/${sessionId}/q${seq}.png`
  }
}

export const logger = new Logger()
