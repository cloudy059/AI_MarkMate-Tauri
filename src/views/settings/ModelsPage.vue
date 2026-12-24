<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/core/api'
import { VENDOR_PRESETS, isLocalKind } from '@/core/ai/registry'
import { useConfig, unwrap, errMsg, genId } from '@/views/sidebar/useGrading'
import type {
  LanNode,
  ProviderConfig,
  ProviderKind,
  ProviderRef,
  ScoreSource,
  TestResult,
  WorkflowConfig
} from '@shared/types'

const props = defineProps<{ section?: string }>()
const { cfg, patch, reload } = useConfig()

// ---------------- 分区导航（锚点 + 高亮） ----------------
const SECTIONS = [
  { key: 'providers', label: 'AI 服务商' },
  { key: 'workflow', label: '模型与规则' }
] as const
type SectionKey = (typeof SECTIONS)[number]['key']
const activeSection = ref<SectionKey>(props.section === 'workflow' ? 'workflow' : 'providers')

function gotoSection(k: SectionKey): void {
  activeSection.value = k
}
watch(
  () => props.section,
  (s) => gotoSection(s === 'workflow' ? 'workflow' : 'providers')
)

// ---------------- 通用工具 ----------------
function inputVal(e: Event): string {
  return (e.target as HTMLInputElement | HTMLSelectElement).value
}
function inputNum(e: Event): number {
  return Number((e.target as HTMLInputElement).value)
}
function checkedVal(e: Event): boolean {
  return (e.target as HTMLInputElement).checked
}

const note = ref('')
function flash(t: string): void {
  note.value = t
  setTimeout(() => {
    if (note.value === t) note.value = ''
  }, 4000)
}

/** 官网控制台地址（照抄原项目 VENDOR_INFO.consoleUrl） */
const CONSOLE_URLS: Partial<Record<ProviderKind, string>> = {
  qwen: 'https://bailian.console.aliyun.com/?apiKey=1#/api-key',
  zhipu: 'https://open.bigmodel.cn/apikey/platform',
  doubao: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
  moonshot: 'https://platform.moonshot.cn/console/api-keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
  openai: 'https://platform.openai.com/api-keys',
  gemini: 'https://aistudio.google.com/apikey',
  xfyun: 'https://console.xfyun.cn/',
  minimax: 'https://platform.minimaxi.com/'
}
function openConsole(kind: ProviderKind): void {
  const url = CONSOLE_URLS[kind]
  if (url) api.openExternal(url)
}

function keyReady(p: ProviderConfig): boolean {
  return isLocalKind(p.kind) || p.kind === 'custom' ? true : Boolean(p.apiKey.trim())
}

// ---------------- 服务商 ----------------
const editingId = ref<string | null>(null)
const draft = ref<ProviderConfig | null>(null)
const showKey = ref(false)
const testingId = ref<string | null>(null)
const testResults = ref<Record<string, TestResult>>({})

function startEdit(p: ProviderConfig): void {
  editingId.value = p.id
  draft.value = { ...p }
  showKey.value = false
}
function cancelEdit(): void {
  editingId.value = null
  draft.value = null
}
function saveProvider(): void {
  const d = draft.value
  if (!d) return
  patch({ providers: cfg.value.providers.map((x) => (x.id === d.id ? { ...d } : x)) })
  editingId.value = null
  draft.value = null
  flash('已保存')
}

type DraftStrField = 'name' | 'baseUrl' | 'apiKey' | 'chatModel' | 'visionModel' | 'ocrModel'
function setDraftStr(f: DraftStrField, e: Event): void {
  if (draft.value) draft.value[f] = inputVal(e)
}
function setDraftNum(e: Event): void {
  if (draft.value) draft.value.timeoutMs = inputNum(e) || 120000
}
function setDraftEnabled(e: Event): void {
  if (draft.value) draft.value.enabled = checkedVal(e)
}

function toggleProvider(p: ProviderConfig): void {
  patch({
    providers: cfg.value.providers.map((x) => (x.id === p.id ? { ...x, enabled: !x.enabled } : x))
  })
}

function addCustom(): void {
  const p: ProviderConfig = {
    id: genId('prov'),
    name: '自定义接口',
    kind: 'custom',
    baseUrl: '',
    apiKey: '',
    chatModel: '',
    visionModel: '',
    ocrModel: '',
    timeoutMs: 120000,
    enabled: true
  }
  patch({ providers: [...cfg.value.providers, p] })
  startEdit(p)
  flash('已新增自定义 OpenAI 协议中转，请填写完整地址（含 /v1）、密钥与模型名')
}

async function runTest(p: ProviderConfig): Promise<void> {
  testingId.value = p.id
  try {
    const r = unwrap(await api.testProvider(p.id))
    testResults.value = { ...testResults.value, [p.id]: r }
    flash(r.ok ? `${p.name} 连接成功（${r.latencyMs}ms）` : `${p.name} 连接失败`)
  } catch (err) {
    flash(errMsg(err))
  } finally {
    testingId.value = null
  }
}

// ---------------- 局域网节点 ----------------
function newLan(): LanNode {
  return {
    id: genId('lan'),
    name: '',
    baseUrl: 'http://192.168.1.100:11434',
    kind: 'ollama',
    apiKey: '',
    enabled: true,
    health: { ok: false, rttMs: 0, checkedAt: 0, models: [] }
  }
}
const lanModal = ref<LanNode | null>(null)
const lanTest = ref<{ id: string; r: TestResult } | null>(null)
const lanBusy = ref(false)

function setLanStr(f: 'name' | 'baseUrl' | 'apiKey', e: Event): void {
  if (lanModal.value) lanModal.value[f] = inputVal(e)
}
function setLanKind(e: Event): void {
  if (lanModal.value) lanModal.value.kind = inputVal(e) as LanNode['kind']
}
function setLanEnabled(e: Event): void {
  if (lanModal.value) lanModal.value.enabled = checkedVal(e)
}

async function saveLan(): Promise<void> {
  const n = lanModal.value
  if (!n) return
  if (!n.name.trim()) {
    flash('请填写节点名称')
    return
  }
  try {
    unwrap(await api.upsertLanNode(n))
    reload()
    lanModal.value = null
    flash('节点已保存')
  } catch (err) {
    flash(errMsg(err))
  }
}
async function testLan(n: LanNode): Promise<void> {
  try {
    const r = unwrap(await api.testLanNode(n))
    lanTest.value = { id: n.id, r }
    flash(r.ok ? `节点「${n.name}」连接成功（${r.latencyMs}ms）` : `节点「${n.name}」连接失败`)
  } catch (err) {
    flash(errMsg(err))
  }
}
async function healthAll(): Promise<void> {
  lanBusy.value = true
  try {
    unwrap(await api.checkLanHealth())
    reload()
    flash('局域网健康检查完成')
  } catch (err) {
    flash(errMsg(err))
  } finally {
    lanBusy.value = false
  }
}
async function removeLan(id: string): Promise<void> {
  try {
    unwrap(await api.removeLanNode(id))
    reload()
    flash('节点已删除')
  } catch (err) {
    flash(errMsg(err))
  }
}
async function toggleLan(n: LanNode): Promise<void> {
  try {
    unwrap(await api.upsertLanNode({ ...n, enabled: !n.enabled }))
    reload()
  } catch (err) {
    flash(errMsg(err))
  }
}

// ---------------- 工作流 ----------------
const wf = computed(() => cfg.value.workflow)
function saveWf(p: Partial<WorkflowConfig>): void {
  patch({ workflow: { ...wf.value, ...p } })
}

const modeOptions = [
  { v: 'A', l: '多模态直评' },
  { v: 'B', l: '本机OCR' },
  { v: 'C', l: '云端OCR' }
] as const
const MODE_DESC: Record<string, string> = {
  A: '整图直接提交多模态模型，一步完成识别与评分；适配字迹潦草、含公式图表的主观题。',
  B: '本机识图模型提取文字与 LaTeX 后再评分，全程数据不出本地。',
  C: '云端识图模型识别后再评分，适配本地算力不足的批量场景。'
}

type RoleKey = 'grader' | 'grader2' | 'ocr'
interface RoleDef {
  key: RoleKey
  label: string
  hint: string
  allowEmpty: boolean
  placeholder: string
  show: boolean
  purpose: string
}
const roleDefs = computed<RoleDef[]>(() => [
  {
    key: 'grader',
    label: '评分模型（主）',
    hint:
      wf.value.mode === 'A'
        ? '评分模型需具备视觉能力（可在下方覆盖指定多模态模型）。'
        : '文本评分模型来源。',
    allowEmpty: false,
    placeholder: wf.value.mode === 'A' ? '留空使用服务商多模态模型' : '留空使用服务商文本评分模型',
    show: true,
    purpose: wf.value.mode === 'A' ? '多模态' : '文本'
  },
  {
    key: 'ocr',
    label: '识别（OCR）模型',
    hint: '模式 B / C 使用：先识别作答文字与公式，再交给评分模型。',
    allowEmpty: false,
    placeholder: '留空使用服务商 OCR / 多模态模型',
    show: wf.value.mode !== 'A',
    purpose: 'OCR/识图'
  },
  {
    key: 'grader2',
    label: '双评第二模型',
    hint: '仅双评模式使用；两个模型需相互独立。',
    allowEmpty: true,
    placeholder: '留空使用服务商默认模型',
    show: true,
    purpose: wf.value.mode === 'A' ? '多模态' : '文本'
  }
])

const SOURCE_OPTIONS: { v: ScoreSource | 'none'; l: string }[] = [
  { v: 'cloud', l: '云端' },
  { v: 'local', l: '本机' },
  { v: 'lan', l: '局域网' }
]
const SOURCE_LABEL: Record<string, string> = {
  none: '不使用',
  cloud: '云端',
  local: '本机',
  lan: '局域网'
}

function roleRef(key: RoleKey): ProviderRef | null {
  return wf.value.roles[key] as ProviderRef | null
}
function setRole(key: RoleKey, v: ProviderRef | null): void {
  saveWf({ roles: { ...wf.value.roles, [key]: v } as WorkflowConfig['roles'] })
}
function roleSource(def: RoleDef): ScoreSource | 'none' {
  const r = roleRef(def.key)
  if (!r) return def.allowEmpty ? 'none' : 'cloud'
  return r.source
}
const cloudProviders = computed(() => cfg.value.providers.filter((p) => !isLocalKind(p.kind)))
const localProviders = computed(() => cfg.value.providers.filter((p) => isLocalKind(p.kind)))

function setSource(def: RoleDef, s: ScoreSource | 'none'): void {
  if (s === 'none') {
    setRole(def.key, null)
    return
  }
  if (s === 'cloud') setRole(def.key, { source: 'cloud', providerId: cloudProviders.value[0]?.id })
  else if (s === 'local') setRole(def.key, { source: 'local', providerId: localProviders.value[0]?.id })
  else if (s === 'lan') setRole(def.key, { source: 'lan', lanNodeId: cfg.value.lanNodes[0]?.id ?? '' })
}
function roleOptions(def: RoleDef): { label: string; value: string }[] {
  const s = roleSource(def)
  if (s === 'lan') {
    return cfg.value.lanNodes.map((n) => ({
      label: `${n.name}${n.health.ok ? '' : '（未连通）'}${n.enabled ? '' : '（停用）'}`,
      value: n.id
    }))
  }
  const list = s === 'local' ? localProviders.value : cloudProviders.value
  return list.map((p) => ({ label: `${p.name}${p.enabled ? '' : '（未启用）'}`, value: p.id }))
}
function roleSelectValue(def: RoleDef): string {
  const r = roleRef(def.key)
  if (!r) return ''
  return r.source === 'lan' ? (r.lanNodeId ?? '') : (r.providerId ?? '')
}
function setRoleId(def: RoleDef, v: string): void {
  const r = roleRef(def.key)
  const s = roleSource(def)
  if (s === 'lan') setRole(def.key, { source: 'lan', lanNodeId: v, model: r?.model })
  else setRole(def.key, { ...(r ?? {}), source: s as 'cloud' | 'local', providerId: v, lanNodeId: undefined })
}
function roleModel(def: RoleDef): string {
  return roleRef(def.key)?.model ?? ''
}
function setRoleModel(def: RoleDef, v: string): void {
  const r = roleRef(def.key)
  const s = roleSource(def)
  if (s === 'lan') setRole(def.key, { source: 'lan', lanNodeId: r?.lanNodeId, model: v })
  else
    setRole(def.key, {
      ...(r ?? {}),
      source: s as 'cloud' | 'local',
      providerId: r?.providerId,
      model: v,
      lanNodeId: undefined
    })
}

// ---------------- 自动化校准 ----------------
const autoStatus = ref<{ impl: string; ok: boolean; message: string } | null>(null)
const calibrating = ref(false)
onMounted(async () => {
  try {
    autoStatus.value = await api.getAutomationStatus()
  } catch {
    /* 忽略 */
  }
})
async function calibrate(): Promise<void> {
  calibrating.value = true
  try {
    autoStatus.value = await api.calibrateAutomation()
    flash(
      autoStatus.value.ok
        ? `键鼠自动化可用：${autoStatus.value.message}`
        : `校准未通过：${autoStatus.value.message}`
    )
  } catch (err) {
    flash(errMsg(err))
  } finally {
    calibrating.value = false
  }
}
</script>

<template>
  <div class="models-page">
    <div v-if="note" class="notice small" style="margin-bottom: 10px">{{ note }}</div>

    <!-- 分区切换：与原项目一致，顶部只保留两个切换按钮 -->
    <div class="section-nav">
      <button
        v-for="s in SECTIONS"
        :key="s.key"
        class="btn btn--sm"
        :class="{ 'btn--primary': activeSection === s.key }"
        @click="gotoSection(s.key)"
      >{{ s.label }}</button>
    </div>

    <!-- ============ 分区一：AI 服务商 ============ -->
    <section v-show="activeSection === 'providers'" id="models-sec-providers" class="section-anchor">
      <div class="card card--flat">
        <div class="card__head">
          <span class="card__title">服务商列表（云端 + 本机）</span>
          <span class="spacer"></span>
          <button class="btn btn--sm btn--primary" @click="addCustom">+ 新增自定义中转</button>
        </div>

        <div class="stack">
          <div v-for="p in cfg.providers" :key="p.id" class="provider-card">
            <div class="provider-row">
              <label class="checkline">
                <input type="checkbox" :checked="p.enabled" @change="toggleProvider(p)" />
              </label>
              <span class="card__title provider-row__name">{{ p.name }}</span>
              <span class="tag" :class="isLocalKind(p.kind) ? 'tag--primary' : ''">
                {{ isLocalKind(p.kind) ? '本机' : '云端' }}
              </span>
              <span v-if="!keyReady(p) && p.enabled" class="tag tag--warning">未填密钥</span>
              <template v-if="testResults[p.id]">
                <span v-if="testResults[p.id].ok" class="tag tag--success">{{ testResults[p.id].latencyMs }}ms</span>
                <span v-else class="tag tag--danger">失败</span>
              </template>
              <span class="spacer"></span>
              <button class="btn btn--sm" :disabled="testingId === p.id" @click="runTest(p)">
                {{ testingId === p.id ? '测试中…' : '测试' }}
              </button>
              <button class="btn btn--sm" @click="startEdit(p)">配置</button>
              <button v-if="CONSOLE_URLS[p.kind]" class="btn btn--sm" @click="openConsole(p.kind)">控制台</button>
            </div>

            <div v-if="testResults[p.id]" class="small muted" style="margin-top: 6px">
              耗时 {{ testResults[p.id].latencyMs }}ms · 模型 {{ testResults[p.id].models.length }} 个 ·
              回复摘要：{{ (testResults[p.id].reply || '').slice(0, 60) || '（无）' }}
              <span v-if="testResults[p.id].error" class="tag tag--danger">{{ testResults[p.id].error }}</span>
            </div>

            <!-- 内联编辑表单 -->
            <div v-if="editingId === p.id && draft" class="stack provider-form">
              <div class="muted small">{{ VENDOR_PRESETS[p.kind]?.hint }}</div>
              <div class="provider-form__head">
                <div class="field">
                  <label class="label">显示名称</label>
                  <input class="input" :value="draft.name" @input="setDraftStr('name', $event)" />
                </div>
                <div class="field">
                  <label class="label">接口地址</label>
                  <input
                    class="input"
                    :value="draft.baseUrl"
                    :disabled="VENDOR_PRESETS[p.kind]?.fixedUrl"
                    placeholder="https://... （OpenAI 兼容地址一般以 /v1 结尾）"
                    @input="setDraftStr('baseUrl', $event)"
                  />
                  <span class="muted small">{{ VENDOR_PRESETS[p.kind]?.fixedUrl ? '官方固定地址，通常无需修改' : '自定义地址可修改' }}</span>
                </div>
              </div>
              <div class="field">
                <label class="label">API 密钥（Key）</label>
                <div class="row">
                  <input
                    class="input"
                    :type="showKey ? 'text' : 'password'"
                    :value="draft.apiKey"
                    :placeholder="isLocalKind(p.kind) ? '（本机服务无需填写）' : 'sk-...'"
                    @input="setDraftStr('apiKey', $event)"
                  />
                  <button class="btn btn--sm" @click="showKey = !showKey">{{ showKey ? '隐藏' : '显示' }}</button>
                </div>
                <span class="muted small">{{ isLocalKind(p.kind) ? '本机服务无需密钥' : '必填，请到对应开放平台控制台获取' }}</span>
              </div>
              <div class="field">
                <label class="label">文本评分模型</label>
                <input class="input" :value="draft.chatModel" placeholder="例：qwen-plus / deepseek-chat" @input="setDraftStr('chatModel', $event)" />
              </div>
              <div class="field">
                <label class="label">多模态识图/直评模型</label>
                <input class="input" :value="draft.visionModel" placeholder="例：qwen3-vl-plus / glm-4v-flash" @input="setDraftStr('visionModel', $event)" />
                <span class="muted small">模式 A（多模态直评）与视觉识别使用；无视觉能力的厂商可留空</span>
              </div>
              <div class="field">
                <label class="label">OCR 专用模型（可选）</label>
                <input class="input" :value="draft.ocrModel" placeholder="例：qwen-vl-ocr / glm-4v-ocr" @input="setDraftStr('ocrModel', $event)" />
                <span class="muted small">留空则使用多模态模型执行 OCR</span>
              </div>
              <div class="grid grid--2">
                <div class="field">
                  <label class="label">超时时间（毫秒）</label>
                  <input class="input" type="number" :value="draft.timeoutMs" @change="setDraftNum" />
                </div>
                <div class="field">
                  <label class="label">启用该服务商</label>
                  <label class="checkline">
                    <input type="checkbox" :checked="draft.enabled" @change="setDraftEnabled" /> 启用
                  </label>
                </div>
              </div>
              <div class="row">
                <button class="btn btn--primary btn--sm" @click="saveProvider">保存</button>
                <button class="btn btn--sm" @click="cancelEdit">取消</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 局域网节点 -->
      <div class="card card--flat" style="margin-top: 12px">
        <div class="card__head">
          <span class="card__title">局域网分布式评分节点</span>
          <span class="spacer"></span>
          <button class="btn btn--sm" :disabled="lanBusy" @click="healthAll">
            {{ lanBusy ? '检查中…' : '健康检查' }}
          </button>
          <button class="btn btn--sm btn--primary" @click="lanModal = newLan()">+ 添加节点</button>
        </div>

        <div v-if="cfg.lanNodes.length === 0" class="muted small">
          尚未添加节点。添加局域网内其他主机部署的服务后，可在「模型与规则」中选择局域网作为评分来源。
        </div>
        <div v-else class="stack">
          <div v-for="n in cfg.lanNodes" :key="n.id" class="provider-card">
            <div class="row row--wrap">
              <label class="checkline">
                <input type="checkbox" :checked="n.enabled" @change="toggleLan(n)" />
              </label>
              <span class="card__title">{{ n.name || n.baseUrl }}</span>
              <span class="tag">{{ n.kind }}</span>
              <span class="tag" :class="n.health.ok ? 'tag--success' : ''">
                {{ n.health.ok ? `健康 ${n.health.rttMs}ms` : '未连通' }}
              </span>
              <span class="spacer"></span>
              <button class="btn btn--sm" @click="testLan(n)">测试</button>
              <button class="btn btn--sm" @click="lanModal = { ...n, health: { ...n.health, models: [...n.health.models] } }">编辑</button>
              <button class="btn btn--sm btn--danger" @click="removeLan(n.id)">删除</button>
            </div>
            <div class="small muted">
              {{ n.baseUrl }}
              <template v-if="n.health.models.length"> · 可用模型 {{ n.health.models.length }} 个</template>
              <template v-if="lanTest && lanTest.id === n.id && !lanTest.r.ok"> · {{ lanTest.r.error }}</template>
            </div>
          </div>
        </div>

        <!-- 节点新增 / 编辑 -->
        <div v-if="lanModal" class="stack provider-form" style="margin-top: 10px">
          <div class="grid grid--2">
            <div class="field">
              <label class="label">节点名称</label>
              <input class="input" :value="lanModal.name" placeholder="例：书房主机 Ollama" @input="setLanStr('name', $event)" />
            </div>
            <div class="field">
              <label class="label">节点类型</label>
              <select class="select" :value="lanModal.kind" @change="setLanKind">
                <option value="ollama">Ollama（/api/chat 协议）</option>
                <option value="lmstudio">LM Studio（OpenAI 兼容）</option>
                <option value="openai">OpenAI 兼容服务（vLLM / 中转等）</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label class="label">接口地址</label>
            <input
              class="input"
              :value="lanModal.baseUrl"
              placeholder="http://192.168.1.100:11434 / http://192.168.1.100:1234/v1"
              @input="setLanStr('baseUrl', $event)"
            />
          </div>
          <div class="grid grid--2">
            <div class="field">
              <label class="label">API 密钥（可选）</label>
              <input class="input" type="password" :value="lanModal.apiKey" @input="setLanStr('apiKey', $event)" />
            </div>
            <div class="field">
              <label class="label">启用该节点</label>
              <label class="checkline">
                <input type="checkbox" :checked="lanModal.enabled" @change="setLanEnabled" /> 启用
              </label>
            </div>
          </div>
          <div v-if="lanTest && lanTest.id === lanModal.id" class="small">
            <span v-if="lanTest.r.ok" class="tag tag--success">
              连接成功 · {{ lanTest.r.latencyMs }}ms · 模型 {{ lanTest.r.models.length }} 个
            </span>
            <span v-else class="tag tag--danger">失败：{{ lanTest.r.error }}</span>
          </div>
          <div class="row">
            <button class="btn btn--primary btn--sm" @click="saveLan">保存</button>
            <button class="btn btn--sm" @click="testLan(lanModal)">测试</button>
            <button class="btn btn--sm" @click="lanModal = null">取消</button>
          </div>
        </div>
      </div>
    </section>

    <!-- ============ 分区二：模型与规则（工作流） ============ -->
    <section v-show="activeSection === 'workflow'" id="models-sec-workflow" class="section-anchor">
      <div class="card card--flat">
        <div class="card__head"><span class="card__title">评分与识别模型</span></div>

        <!-- 识别评分模式 A/B/C -->
        <label class="label">识别评分模式</label>
        <div class="segmented">
          <button
            v-for="m in modeOptions"
            :key="m.v"
            class="segmented__item"
            :class="{ 'segmented__item--active': wf.mode === m.v }"
            @click="saveWf({ mode: m.v })"
          >{{ m.l }}</button>
        </div>
        <div class="muted small" style="margin-top: 6px">{{ MODE_DESC[wf.mode] }}</div>

        <!-- 三个角色模型 -->
        <div v-for="def in roleDefs.filter((d) => d.show)" :key="def.key" class="role-editor">
          <label class="label" style="margin-top: 10px">{{ def.label }}</label>
          <div class="muted small">{{ def.hint }}</div>
          <div class="segmented" style="margin-top: 6px">
            <button
              v-if="def.allowEmpty"
              class="segmented__item"
              :class="{ 'segmented__item--active': roleSource(def) === 'none' }"
              @click="setSource(def, 'none')"
            >不使用</button>
            <button
              v-for="s in SOURCE_OPTIONS"
              :key="s.v"
              class="segmented__item"
              :class="{ 'segmented__item--active': roleSource(def) === s.v }"
              @click="setSource(def, s.v)"
            >{{ s.l }}</button>
          </div>
          <div v-if="roleSource(def) !== 'none'" class="stack" style="margin-top: 8px">
            <span v-if="roleSource(def) === 'lan' && cfg.lanNodes.length === 0" class="tag tag--warning">
              尚未添加局域网节点，请先到「AI 服务商」分区添加
            </span>
            <select class="select" :value="roleSelectValue(def)" @change="setRoleId(def, inputVal($event))">
              <option v-for="o in roleOptions(def)" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
            <input
              class="input"
              :placeholder="def.placeholder"
              :value="roleModel(def)"
              @change="setRoleModel(def, inputVal($event))"
            />
          </div>
          <div class="muted small">（{{ def.purpose }}用途 · 来源：{{ SOURCE_LABEL[roleSource(def)] }}）</div>
        </div>
      </div>

      <!-- 批改节奏与规则：与原项目一致，仅翻页等待 + 全局规则 Prompt -->
      <div class="card card--flat" style="margin-top: 12px">
        <div class="card__head"><span class="card__title">批改节奏与全局规则</span></div>

        <div class="row row--wrap" style="margin-top: 8px">
          <label class="label" style="margin: 0">提交后等待翻页时间：</label>
          <input
            class="input"
            style="width: 130px"
            type="number"
            step="0.5"
            min="0.5"
            max="60"
            :value="wf.nextDelayMs / 1000"
            @change="saveWf({ nextDelayMs: Math.max(0.5, inputNum($event) || 2) * 1000 })"
          />
          <span class="muted small">秒</span>
        </div>

        <div class="field" style="margin-top: 12px">
          <label class="label">全局评分规则 Prompt</label>
          <div class="muted small">全局打分规则与约束（支持 Markdown / LaTeX），随每题发送（含分小题场景）。</div>
          <textarea
            class="textarea"
            rows="4"
            :value="wf.rulesPrompt"
            placeholder="例：你是一位严谨且经验丰富的阅卷老师……错别字不扣分；结果正确但过程缺失时给一半分……"
            @change="saveWf({ rulesPrompt: inputVal($event) })"
          ></textarea>
        </div>
      </div>

      <!-- 自动化校准 -->
      <div class="card card--flat" style="margin-top: 12px">
        <div class="card__head"><span class="card__title">键鼠自动化状态</span></div>
        <div v-if="autoStatus" class="row row--wrap">
          <span class="tag" :class="autoStatus.ok ? 'tag--success' : 'tag--danger'">
            {{ autoStatus.impl === 'nut' ? '原生键鼠驱动' : autoStatus.impl === 'native' ? '原生键鼠驱动' : '系统脚本键鼠' }}
          </span>
          <span class="muted small">{{ autoStatus.message }}</span>
        </div>
        <div v-else class="muted small">正在读取自动化状态…</div>
        <button class="btn btn--sm btn--block" style="margin-top: 10px" :disabled="calibrating" @click="calibrate">
          {{ calibrating ? '校准中…' : '重新校准' }}
        </button>
      </div>
    </section>
  </div>
</template>
