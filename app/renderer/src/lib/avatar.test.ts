import { describe, expect, it } from 'vitest'
import { AVATAR_LIMIT, checkAvatar } from './avatar.js'

const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0))
const PNG = bytes('\x89PNG\r\n\x1a\n\0\0\0\r')
const JPG = bytes('\xff\xd8\xff\xe0\0\x10JFIF\0\x01')
const WEBP = bytes('RIFF\x24\0\0\0WEBP')

describe('whether an image can be used as a photo', () => {
  it('accepts PNG, JPG and WebP up to 2 MB', () => {
    for (const head of [PNG, JPG, WEBP]) expect(checkAvatar(AVATAR_LIMIT, head)).toBeNull()
  })
  it('says how large a file over 2 MB is', () => {
    expect(checkAvatar(3_400_000, JPG)).toEqual({ kind: 'tooLarge', mb: '3.4' })
    expect(checkAvatar(AVATAR_LIMIT + 1, PNG)).toEqual({ kind: 'tooLarge', mb: '2.1' })
  })
  it('goes by content, so other formats, renamed files and empty files are rejected', () => {
    for (const head of [bytes('GIF89a'), bytes('%PDF-1.7'), bytes('RIFF\x24\0\0\0WAVE'), new Uint8Array()]) expect(checkAvatar(100, head)).toEqual({ kind: 'format' })
  })
})
