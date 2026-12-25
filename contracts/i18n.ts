export type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string

export const UiLanguage = ['zh', 'en'] as const
export type UiLanguage = (typeof UiLanguage)[number]
