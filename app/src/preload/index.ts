import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import { IPC, type Api, type AppState } from '../shared/types'

const api: Api = {
  getState: () => ipcRenderer.invoke(IPC.getState),
  onState: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, s: AppState): void => cb(s)
    ipcRenderer.on(IPC.push, handler)
    return () => {
      ipcRenderer.removeListener(IPC.push, handler)
    }
  },
  saveCurrent: (name) => ipcRenderer.invoke(IPC.saveCurrent, name),
  switchTo: (id, restartRuns) => ipcRenderer.invoke(IPC.switchTo, id, restartRuns),
  renameSlot: (id, name) => ipcRenderer.invoke(IPC.renameSlot, id, name),
  deleteSlot: (id) => ipcRenderer.invoke(IPC.deleteSlot, id),
  refreshUsage: () => ipcRenderer.invoke(IPC.refreshUsage),
  clearExhausted: () => ipcRenderer.invoke(IPC.clearExhausted),
  startLogin: (browser, reloginSlotId) =>
    ipcRenderer.invoke(IPC.startLogin, browser, reloginSlotId),
  cancelLogin: () => ipcRenderer.invoke(IPC.cancelLogin),
  completeLogin: (name) => ipcRenderer.invoke(IPC.completeLogin, name),
  copyLoginUrl: () => ipcRenderer.invoke(IPC.copyLoginUrl),
  pickFolder: () => ipcRenderer.invoke(IPC.pickFolder),
  launch: (folder, cont) => ipcRenderer.invoke(IPC.launch, folder, cont),
  setConfig: (patch) => ipcRenderer.invoke(IPC.setConfig, patch),
  installIntegration: () => ipcRenderer.invoke(IPC.installIntegration),
  uninstallIntegration: () => ipcRenderer.invoke(IPC.uninstallIntegration),
  checkRoutingSetup: () => ipcRenderer.invoke(IPC.routingSetupCheck),
  installSkill: (overwrite) => ipcRenderer.invoke(IPC.installSkill, overwrite),
  uninstallSkill: () => ipcRenderer.invoke(IPC.uninstallSkill),
  agySaveCurrent: (name) => ipcRenderer.invoke(IPC.agySaveCurrent, name),
  agySwitch: (id) => ipcRenderer.invoke(IPC.agySwitch, id),
  agyRename: (id, name) => ipcRenderer.invoke(IPC.agyRename, id, name),
  agyDelete: (id) => ipcRenderer.invoke(IPC.agyDelete, id),
  agyStartLogin: () => ipcRenderer.invoke(IPC.agyStartLogin),
  agyCancelLogin: () => ipcRenderer.invoke(IPC.agyCancelLogin),
  agyFinishLogin: () => ipcRenderer.invoke(IPC.agyFinishLogin),
  agyRefreshQuota: () => ipcRenderer.invoke(IPC.agyRefreshQuota),
  codexSaveCurrent: (name) => ipcRenderer.invoke(IPC.codexSaveCurrent, name),
  codexSwitch: (id) => ipcRenderer.invoke(IPC.codexSwitch, id),
  codexRename: (id, name) => ipcRenderer.invoke(IPC.codexRename, id, name),
  codexDelete: (id) => ipcRenderer.invoke(IPC.codexDelete, id),
  codexStartLogin: () => ipcRenderer.invoke(IPC.codexStartLogin),
  codexCancelLogin: () => ipcRenderer.invoke(IPC.codexCancelLogin),
  codexRefreshUsage: () => ipcRenderer.invoke(IPC.codexRefreshUsage),
  copilotSaveCurrent: (name) => ipcRenderer.invoke(IPC.copilotSaveCurrent, name),
  copilotSwitch: (id) => ipcRenderer.invoke(IPC.copilotSwitch, id),
  copilotRename: (id, name) => ipcRenderer.invoke(IPC.copilotRename, id, name),
  copilotDelete: (id) => ipcRenderer.invoke(IPC.copilotDelete, id),
  copilotStartLogin: () => ipcRenderer.invoke(IPC.copilotStartLogin),
  copilotCancelLogin: () => ipcRenderer.invoke(IPC.copilotCancelLogin),
  copilotRefreshUsage: () => ipcRenderer.invoke(IPC.copilotRefreshUsage),
  setRouting: (r) => ipcRenderer.invoke(IPC.setRouting, r),
  checkUpdate: () => ipcRenderer.invoke(IPC.checkUpdate),
  downloadUpdate: () => ipcRenderer.invoke(IPC.downloadUpdate),
  applyUpdate: () => ipcRenderer.invoke(IPC.applyUpdate),
  openReleasePage: () => ipcRenderer.invoke(IPC.openReleasePage)
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
