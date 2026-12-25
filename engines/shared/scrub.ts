import { homedir, userInfo } from 'node:os'

const DROP_KEYS = new Set(['account', 'email', 'accountId', 'orgId', 'orgName', 'organizationUuid', 'stored_login_organization_uuid', 'storedLoginOrganizationUuid'])

export function scrub(value: unknown): unknown {
  const home = homedir()
  const user = userInfo().username
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      return v
        .split(home).join('<HOME>')
        .split(user).join('<USER>')
        .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<EMAIL>')
    }
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v)) if (!DROP_KEYS.has(k)) out[k] = walk(x)
      return out
    }
    return v
  }
  return walk(value)
}
