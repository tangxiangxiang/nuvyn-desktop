import { contextBridge, ipcRenderer } from 'electron'
import type { NuvynApi } from '../shared/contracts.js'

const api: NuvynApi = {
  app: {
    getInfo: () => ipcRenderer.invoke('app:info'),
    getRuntimeStatus: () => ipcRenderer.invoke('app:status'),
    retryStartup: () => ipcRenderer.invoke('app:retry'),
    openLogs: () => ipcRenderer.invoke('app:open-logs'),
  },
  appearance: {
    get: () => ipcRenderer.invoke('appearance:get'),
    set: value => ipcRenderer.invoke('appearance:set', value),
  },
}

contextBridge.exposeInMainWorld('nuvyn', api)
