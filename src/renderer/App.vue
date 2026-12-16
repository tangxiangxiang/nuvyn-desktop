<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { darkTheme, NConfigProvider, NRadioButton, NRadioGroup } from 'naive-ui'
import { brandTokenStyles, type BrandTheme, type DisplayMode } from './ui/appearance'
import { createNuvynNaiveThemeOverrides } from './ui/naiveTheme'
import type { Appearance, RuntimeState } from '../shared/contracts'

const route = useRoute()
const router = useRouter()
const state = ref<RuntimeState>('Starting')
const appearance = ref<Appearance>({ displayMode: 'system', brand: 'ink' })
const systemDark = ref(window.matchMedia('(prefers-color-scheme: dark)').matches)
const media = window.matchMedia('(prefers-color-scheme: dark)')
const scheme = computed(() => appearance.value.displayMode === 'system'
  ? (systemDark.value ? 'dark' : 'light') : appearance.value.displayMode)
const overrides = computed(() => createNuvynNaiveThemeOverrides(scheme.value, appearance.value.brand))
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
    const next = result.ok ? result.value : 'Failed'
    if (next === 'Ready' && state.value === 'Ready') {
      timer = window.setTimeout(refresh, 2000)
    } else if (next === 'Ready') {
      const settings = await window.nuvyn.appearance.get()
      if (!active) return
      if (settings.ok) {
        appearance.value = settings.value
        state.value = 'Ready'
        timer = window.setTimeout(refresh, 2000)
      } else state.value = 'Failed'
    } else {
      state.value = next
      if (next !== 'Failed') timer = window.setTimeout(refresh, 500)
    }
  } catch { state.value = 'Failed' }
}
async function save(value: Appearance) {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    const result = await window.nuvyn.appearance.set(value)
    if (result.ok) appearance.value = result.value
    else error.value = '设置保存失败，请重试。'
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
      <span>{{ state === 'Failed' ? '工作区无法安全启动。请检查数据目录权限并关闭其他实例后重试。请勿删除数据库或密钥。' : state }}</span>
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
