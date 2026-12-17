<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { darkTheme, NConfigProvider, NRadioButton, NRadioGroup } from 'naive-ui'
import { brandTokenStyles, type BrandTheme, type DisplayMode } from './ui/appearance'
import { createNuvynNaiveThemeOverrides } from './ui/naiveTheme'
import type { Appearance, RuntimeState } from '../shared/contracts'
import type { RuntimeFailureCode } from '../shared/runtimeErrors'

const route = useRoute()
const router = useRouter()
const state = ref<RuntimeState>('Starting')
const appearance = ref<Appearance>({ displayMode: 'system', brand: 'ink' })
const systemDark = ref(window.matchMedia('(prefers-color-scheme: dark)').matches)
const media = window.matchMedia('(prefers-color-scheme: dark)')
const scheme = computed(() => appearance.value.displayMode === 'system'
  ? (systemDark.value ? 'dark' : 'light') : appearance.value.displayMode)
const overrides = computed(() => createNuvynNaiveThemeOverrides(scheme.value, appearance.value.brand))
const startupError = ref<RuntimeFailureCode>()
const startupBusy = ref(false)
const error = ref('')
const saving = ref(false)
let timer: number | undefined
let active = true

function applyTheme() {
  const root = document.documentElement
  root.dataset.theme = scheme.value
  root.dataset.brandTheme = appearance.value.brand
  for (const [key, value] of Object.entries(brandTokenStyles(appearance.value.brand, scheme.value))) {
    root.style.setProperty(key, value)
  }
}
watch([scheme, () => appearance.value.brand], applyTheme, { immediate: true })
function onMedia(event: MediaQueryListEvent) { systemDark.value = event.matches }

async function refresh() {
  try {
    const result = await window.nuvyn.app.getRuntimeStatus()
    if (!active) return
    const status = result.ok ? result.value : { state: 'Failed' as const }
    const next = status.state
    startupError.value = next === 'Failed' ? status.error : undefined
    if (next === 'Ready' && state.value === 'Ready') {
      timer = window.setTimeout(refresh, 2000)
    } else if (next === 'Ready') {
      const settings = await window.nuvyn.appearance.get()
      if (!active) return
      if (settings.ok) {
        appearance.value = settings.value
        state.value = 'Ready'
        timer = window.setTimeout(refresh, 2000)
      } else { state.value = 'Failed'; startupError.value = 'backend-startup-failed' }
    } else {
      state.value = next
      if (next !== 'Failed') timer = window.setTimeout(refresh, 500)
    }
  } catch { state.value = 'Failed'; startupError.value = 'backend-unexpected-exit' }
}
const startupMessages: Record<RuntimeFailureCode, string> = {
  'storage-ownership-conflict': '数据正在由另一个 Nuvyn 实例使用。请关闭其他实例后重试。',
  'unsafe-storage-path': '数据目录路径不安全，应用已停止访问该目录。',
  'unsafe-database-file': '数据库文件或其 SQLite 辅助文件不安全，应用已停止访问。',
  'unsupported-schema-version': '数据库版本高于此应用支持的版本。',
  'database-structure-mismatch': '数据库结构与此应用支持的结构不一致。',
  'database-integrity-failure': '数据库完整性检查未通过。',
  'database-migration-failure': '数据库初始化或升级失败。',
  'master-key-missing': '实例密钥或校验信息缺失。请勿删除或替换数据文件。',
  'master-key-invalid': '实例密钥校验失败。请勿删除或替换数据文件。',
  'master-key-binding-mismatch': '实例密钥与本地存储身份不匹配。',
  'master-key-binding-unverified': '此 Phase 0 实例使用旧式密钥校验；详细状态已记录到本地日志。',
  'storage-pairing-mismatch': '数据库与 Vault 的配对身份不匹配。',
  'initialization-recovery-required': '首次初始化状态无法安全验证，应用已保留现有文件。',
  'backend-startup-timeout': '本地运行时启动超时。',
  'backend-unexpected-exit': '本地运行时意外退出。',
  'backend-shutdown-timeout': '本地运行时未能按时关闭。',
  'permission-denied': '应用没有访问数据目录的权限。',
  'backend-startup-failed': '工作区无法安全启动。请查看错误码和本地日志。',
}
const startupMessage = computed(() => startupError.value
  ? startupMessages[startupError.value] : '正在安全检查本地工作区…')
async function retryStartup() {
  if (startupBusy.value) return
  startupBusy.value = true
  try {
    const result = await window.nuvyn.app.retryStartup()
    if (result.ok) {
      state.value = result.value.state
      startupError.value = result.value.error
    } else if (result.error.code === 'not-accepted') {
      startupError.value = 'backend-startup-failed'
    }
  } catch { startupError.value = 'backend-unexpected-exit' }
  finally { startupBusy.value = false; void refresh() }
}
async function openLogs() { await window.nuvyn.app.openLogs().catch(() => undefined) }
async function save(value: Appearance) {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    const result = await window.nuvyn.appearance.set(value)
    if (result.ok) appearance.value = result.value
    else if (result.error.code === 'outcome-unknown') {
      const actual = await window.nuvyn.appearance.get()
      if (actual.ok) {
        appearance.value = actual.value
        error.value = '已重新读取设置的实际状态。'
      } else error.value = '设置写入结果暂时无法确认；请稍后重新读取。'
    } else error.value = '设置保存失败，请重试。'
  } catch { error.value = '设置保存失败，请重试。' }
  finally { saving.value = false }
}
function setMode(value: string | number) {
  if (value === 'system' || value === 'light' || value === 'dark') void save({ ...appearance.value, displayMode: value as DisplayMode })
}
function setBrand(value: string | number) {
  if (value === 'ink' || value === 'violet') void save({ ...appearance.value, brand: value as BrandTheme })
}
onMounted(() => { media.addEventListener('change', onMedia); void refresh() })
onUnmounted(() => { active = false; clearTimeout(timer); media.removeEventListener('change', onMedia) })
</script>

<template>
  <NConfigProvider :theme="scheme === 'dark' ? darkTheme : null" :theme-overrides="overrides">
    <div v-if="state !== 'Ready'" class="startup" role="status">
      <img src="/logo-ink-dark.svg" alt="" width="48" height="48">
      <span>{{ state === 'Failed' ? startupMessage : '正在启动本地工作区…' }}</span>
      <code v-if="state === 'Failed' && startupError">{{ startupError }}</code>
      <div v-if="state === 'Failed'" class="startup-actions">
        <button :disabled="startupBusy" @click="retryStartup">{{ startupBusy ? '正在重试…' : '重试' }}</button>
        <button @click="openLogs">打开日志目录</button>
      </div>
    </div>
    <div v-else class="workspace">
      <aside>
        <div class="brand"><img src="/logo-ink-light.svg" alt="" width="32" height="32"> Nuvyn Desktop</div>
        <nav aria-label="工作区">
          <button :class="{ selected: route.path === '/' }" @click="router.push('/')">工作区</button>
          <button :class="{ selected: route.path === '/settings' }" @click="router.push('/settings')">设置</button>
        </nav>
        <div class="planned">
          <span>Note · 开发中</span><span>Diary · 开发中</span>
          <span>Ledger · 开发中</span><span>Board · 开发中</span>
        </div>
      </aside>
      <main>
        <template v-if="route.path === '/settings'">
          <h1>外观设置</h1>
          <section>
            <h2>显示模式</h2>
            <NRadioGroup :value="appearance.displayMode" :disabled="saving" @update:value="setMode">
              <NRadioButton value="system">跟随系统</NRadioButton>
              <NRadioButton value="light">浅色</NRadioButton>
              <NRadioButton value="dark">深色</NRadioButton>
            </NRadioGroup>
          </section>
          <section>
            <h2>品牌主题</h2>
            <NRadioGroup :value="appearance.brand" :disabled="saving" @update:value="setBrand">
              <NRadioButton value="ink">Ink</NRadioButton>
              <NRadioButton value="violet">Violet</NRadioButton>
            </NRadioGroup>
          </section>
          <p v-if="error" role="alert">{{ error }}</p>
        </template>
        <template v-else>
          <h1>工作区</h1>
          <p>桌面运行环境已就绪。</p>
          <button class="link" @click="router.push('/settings')">打开外观设置</button>
        </template>
      </main>
    </div>
  </NConfigProvider>
</template>
