import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { mkdirSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Backend } from './backend.js'
import { isAppearance, type Result } from '../shared/contracts.js'

app.setName('Nuvyn Desktop')
const smoke = process.argv.includes('--smoke-test')
const smokePath = process.argv.find(arg => arg.startsWith('--smoke-user-data='))?.slice('--smoke-user-data='.length)
if (smoke) {
  if (!smokePath || !path.isAbsolute(smokePath)) throw new Error('An absolute smoke test directory is required')
  const root = realpathSync(smokePath)
  const relative = path.relative(realpathSync(os.tmpdir()), root)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Smoke directory must be inside the system temporary directory')
  app.setPath('userData', root)
} else if (!app.isPackaged) {
  const development = path.join(app.getPath('appData'), 'Nuvyn Desktop Development')
  mkdirSync(development, { recursive: true, mode: 0o700 })
  app.setPath('userData', development)
}

const backend = new Backend()
let window: BrowserWindow | undefined
let quitting = false
let canQuit = false
let logsDirectory = ''
const index = path.join(__dirname, 'renderer', 'index.html')
const backendRoot = () => app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'out') : __dirname
const invalid = (): Result<never> => ({ ok: false, error: { code: 'invalid-request' } })

function trusted(event: Electron.IpcMainInvokeEvent) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return false
  try {
    const url = new URL(event.senderFrame.url)
    return url.protocol === 'file:' && path.resolve(fileURLToPath(url)) === path.resolve(index)
  } catch { return false }
}

function installIpc() {
  ipcMain.handle('app:info', event => trusted(event)
    ? { ok: true, value: { name: app.getName(), version: app.getVersion() } } : invalid())
  ipcMain.handle('app:status', event => trusted(event) ? backend.getStatus() : invalid())
  ipcMain.handle('app:retry', async event => {
    if (!trusted(event)) return invalid()
    return backend.retry()
  })
  ipcMain.handle('app:open-logs', async event => {
    if (!trusted(event) || !logsDirectory) return invalid()
    try {
      const error = await shell.openPath(logsDirectory)
      return error ? { ok: false, error: { code: 'unavailable' } } : { ok: true, value: null }
    } catch { return { ok: false, error: { code: 'unavailable' } } }
  })
  ipcMain.handle('appearance:get', event => trusted(event) ? backend.request('appearance.get') : invalid())
  ipcMain.handle('appearance:set', (event, value: unknown) => {
    if (!trusted(event) || !isAppearance(value)) return invalid()
    return backend.request('appearance.set', value)
  })
}

function createWindow() {
  window = new BrowserWindow({
    width: 1200, height: 800, minWidth: 720, minHeight: 480, show: false,
    backgroundColor: '#252526',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, devTools: !app.isPackaged,
    },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-attach-webview', event => event.preventDefault())
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => { window = undefined })
  void window.loadFile(index).catch(() => {
    backend.state = 'Failed'
    dialog.showErrorBox('Nuvyn Desktop', '无法加载工作区，请重新安装应用后重试。')
    app.quit()
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', event => {
    if (canQuit) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    void backend.stop().finally(() => { canQuit = true; app.quit() })
  })
  void app.whenReady().then(() => {
    const root = backendRoot()
    mkdirSync(app.getPath('userData'), { recursive: true, mode: 0o700 })
    logsDirectory = path.join(app.getPath('userData'), 'logs')
    backend.configureDiagnostics(logsDirectory, app.getVersion())
    installIpc()
    createWindow()
    backend.start(path.join(root, 'backend.cjs'), app.getPath('userData'), path.join(root, 'migrations'), app.getVersion())
  }).catch(() => {
    dialog.showErrorBox('Nuvyn Desktop', '无法启动应用，请检查数据目录权限后重试。')
    app.quit()
  })
}
