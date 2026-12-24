<script setup lang="ts">
import { onMounted, ref } from 'vue'
import api from '@/core/api'
import { nativeWindows } from '@/core/bridge'
import type { HistoryDetailPayload, QuestionRecord } from '@shared/types'
import HandIcon from '@/components/HandIcon.vue'
import '../../styles/history.css'

const records = ref<QuestionRecord[]>([])
const loading = ref(true)
const error = ref('')

const detailOpen = ref(false)
const detailLoading = ref(false)
const detail = ref<HistoryDetailPayload | null>(null)
const detailError = ref('')

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function statusLabel(r: QuestionRecord): string {
  if (r.submitStatus === 'auto' || r.submitStatus === 'manual') return '已提交'
  if (r.submitStatus === 'skipped') return '已跳过'
  if (r.submitStatus === 'failed') return '失败'
  return '进行中'
}

function timeLabel(r: QuestionRecord): string {
  const ts = r.finishedAt ?? r.startedAt
  if (!ts) return '-'
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

async function openDetail(sessionId: string, seq: number): Promise<void> {
  detailLoading.value = true
  detailError.value = ''
  detail.value = null
  detailOpen.value = true
  try {
    detail.value = await api.getHistoryDetail(sessionId, seq)
  } catch (err) {
    detailError.value = errMsg(err)
  } finally {
    detailLoading.value = false
  }
}

function close(): void {
  void nativeWindows.close('history')
}

onMounted(async () => {
  try {
    records.value = (await api.getGradingHistory()).slice().reverse()
  } catch (err) {
    error.value = errMsg(err)
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="window history-window">
    <div class="titlebar titlebar--drag" data-tauri-drag-region="deep">
      <span class="titlebar__title">阅卷历史</span>
      <span class="titlebar__spacer"></span>
      <span class="muted small">共 {{ records.length }} 题</span>
      <button class="icon-btn icon-btn--danger" title="关闭" @click="close"><HandIcon name="close" :size="15" /></button>
    </div>

    <div class="scroll history-body">
      <div v-if="error" class="notice notice--danger">{{ error }}</div>
      <div v-else-if="loading" class="empty">正在读取阅卷历史…</div>
      <div v-else-if="!records.length" class="empty">暂无阅卷记录</div>

      <div v-for="r in records" :key="`${r.sessionId}-${r.seq}`" class="card history-item">
        <div class="history-item__head">
          <span class="tag" :class="r.submitStatus === 'auto' || r.submitStatus === 'manual' ? 'tag--success' : ''">
            第 {{ r.seq }} 题 · {{ statusLabel(r) }}
          </span>
          <span
            v-if="r.usedModels.length"
            class="muted small history-models"
            :title="r.usedModels.join(' / ')"
          >模型：{{ r.usedModels.join(' / ') }}</span>
          <span class="muted small">{{ timeLabel(r) }}</span>
          <span class="spacer"></span>
          <strong class="history-score">{{ r.finalScore ?? '-' }} 分</strong>
          <button class="btn btn--sm" @click="openDetail(r.sessionId, r.seq)">详情</button>
        </div>
        <div v-if="r.subScores.length" class="history-subs">
          <span v-for="(s, i) in r.subScores" :key="`${s.subId}-${i}`" class="tag small">
            小题{{ i + 1 }}--{{ typeof s.finalScore === 'number' ? s.finalScore : '-' }}分
          </span>
        </div>
      </div>
    </div>

    <div class="history-foot">
      <button class="btn" @click="close">关闭</button>
    </div>

    <div v-if="detailOpen" class="modal-mask" @click.self="detailOpen = false">
      <div class="modal modal--wide">
        <div class="modal__head">
          <span class="card__title">第 {{ detail?.record.seq ?? '-' }} 题 · 阅卷详情</span>
          <button class="icon-btn" title="关闭" @click="detailOpen = false"><HandIcon name="close" :size="15" /></button>
        </div>
        <div class="modal__body detail-body">
          <div v-if="detailError" class="notice notice--danger">{{ detailError }}</div>
          <div v-else-if="detailLoading" class="empty">正在读取阅卷详情…</div>
          <template v-else-if="detail">
            <div class="detail-layout">
              <div class="detail-block">
                <div class="detail-title">答题截图</div>
                <div class="detail-image">
                  <img v-if="detail.captureDataUrl" :src="detail.captureDataUrl" alt="答题卡截图" />
                  <span v-else class="muted small">（无原图）</span>
                </div>
              </div>
              <div class="detail-block">
                <div class="detail-title">得分情况</div>
                <div class="detail-scores">
                  <div v-if="detail.record.subScores.length" class="history-subs">
                    <span v-for="(s, i) in detail.record.subScores" :key="`${s.subId}-${i}`" class="tag small">
                      小题{{ i + 1 }}--{{ typeof s.finalScore === 'number' ? s.finalScore : '-' }}分
                    </span>
                  </div>
                  <div class="detail-total">总分：{{ detail.record.finalScore ?? '-' }} 分</div>
                  <div v-for="(s, i) in detail.record.subScores" :key="`why-${s.subId}-${i}`" class="muted small detail-reason">
                    小题{{ i + 1 }}：{{ s.reason || '（无判定说明）' }}
                  </div>
                </div>
              </div>
            </div>
          </template>
          <div v-else class="empty">未找到该记录</div>
        </div>
        <div class="modal__foot">
          <button class="btn" @click="detailOpen = false">关闭</button>
        </div>
      </div>
    </div>
  </div>
</template>
