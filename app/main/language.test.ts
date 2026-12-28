import { describe, expect, it } from 'vitest'
import { pickLanguage } from './language.js'

describe('pickLanguage', () => {
  it('uses Chinese on a Chinese system', () => {
    expect(pickLanguage(['zh-Hans-CN', 'en-US'])).toBe('zh')
  })
  it('uses English for every other language', () => {
    expect(pickLanguage(['fr-FR', 'zh-Hans'])).toBe('en')
    expect(pickLanguage([])).toBe('en')
  })
})
