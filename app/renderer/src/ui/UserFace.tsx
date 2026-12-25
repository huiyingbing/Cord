import { initial, useStore, useT } from '../lib/store.js'

export function UserFace({ small }: { small?: boolean }) {
  const t = useT()
  const avatar = useStore((s) => s.settings?.avatar)
  const name = useStore((s) => s.settings?.userName ?? '')
  return avatar ? <img className="face" src={avatar} alt="" /> : <>{initial(name) ?? t(small ? 'left.you.ini' : 'left.you')}</>
}
