import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { EVENT_CHANNEL, IPC_CHANNEL } from '../shared/channel.js'
import type { CordBridge, CordEvent } from '../shared/ipc.js'

const bridge: CordBridge = {
  invoke: (method, input) => ipcRenderer.invoke(IPC_CHANNEL, method, input),
  on(listener) {
    const handler = (_event: IpcRendererEvent, payload: CordEvent) => listener(payload)
    ipcRenderer.on(EVENT_CHANNEL, handler)
    return () => {
      ipcRenderer.off(EVENT_CHANNEL, handler)
    }
  }
}

contextBridge.exposeInMainWorld('cord', bridge)
