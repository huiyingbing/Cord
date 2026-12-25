import type { IpcInput, IpcMethodName, IpcOutput } from '../../../shared/ipc.js'

export function call<M extends IpcMethodName>(method: M, input: IpcInput<M>): Promise<IpcOutput<M>> {
  return window.cord.invoke(method, input)
}
