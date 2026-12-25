import type { UiLanguage } from '../../contracts/i18n.js'

export function pickLanguage(preferred: readonly string[]): UiLanguage {
  const first = preferred[0]?.toLowerCase() ?? ''
  return first.startsWith('zh') ? 'zh' : 'en'
}
