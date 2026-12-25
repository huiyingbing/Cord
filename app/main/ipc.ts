import { ipcMain } from 'electron'
import { IPC_CHANNEL, ipcMethods, type IpcInput, type IpcMethodName, type IpcOutput } from '../shared/ipc.js'

export type Handlers = { [M in IpcMethodName]: (input: IpcInput<M>) => Promise<IpcOutput<M>> | IpcOutput<M> }

export function registerIpc(current: (name: IpcMethodName) => Promise<Partial<Handlers>>): void {
  ipcMain.handle(IPC_CHANNEL, async (_event, method: unknown, input: unknown) => {
    if (typeof method !== 'string' || !Object.hasOwn(ipcMethods, method)) throw new Error(`unknown method: ${String(method)}`)
    const name = method as IpcMethodName
    const spec = ipcMethods[name]
    const parsed = spec.input.parse(input)
    const handler = (await current(name))[name] as ((i: unknown) => unknown) | undefined
    if (!handler) throw new Error('data not available')
    const result = await handler(parsed)
    return spec.output.parse(result)
  })
}
