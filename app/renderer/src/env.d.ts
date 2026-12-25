import type { CordBridge } from '../../shared/ipc.js'

declare global {
  interface Window {
    cord: CordBridge
  }
}
