import type { UiLanguage } from '../../../../contracts/i18n.js'
import zh from './zh.json'
import en from './en.json'

export type TextKey = keyof typeof zh

const tables: Record<UiLanguage, Record<TextKey, string>> = { zh, en }

export function translate(language: UiLanguage, key: TextKey, params?: Readonly<Record<string, string | number>>): string {
  const template = tables[language][key]
  if (!params) return template
  return template.replace(/\{(\w+)(?:\|([^{}|]*)\|([^{}|]*))?\}/g, (whole, name: string, one?: string, many?: string) => {
    if (!(name in params)) return whole
    if (one === undefined || many === undefined) return String(params[name])
    return Number(params[name]) === 1 ? one : many
  })
}
