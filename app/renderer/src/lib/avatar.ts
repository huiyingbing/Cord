export const AVATAR_LIMIT = 2 * 1024 * 1024
const SIDE = 256

export type AvatarProblem = { kind: 'tooLarge'; mb: string } | { kind: 'format' } | { kind: 'unreadable' }

function isPhoto(head: Uint8Array): boolean {
  const text = String.fromCharCode(...head.slice(0, 12))
  return text.startsWith('\x89PNG\r\n\x1a\n') || text.startsWith('\xff\xd8\xff') || (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP')
}

export function checkAvatar(size: number, head: Uint8Array): AvatarProblem | null {
  if (!isPhoto(head)) return { kind: 'format' }
  return size > AVATAR_LIMIT ? { kind: 'tooLarge', mb: (size / 1e6).toFixed(1) } : null
}

export async function readAvatar(file: File): Promise<{ image: string } | { problem: AvatarProblem }> {
  let bitmap: ImageBitmap
  try {
    const problem = checkAvatar(file.size, new Uint8Array(await file.slice(0, 12).arrayBuffer()))
    if (problem) return { problem }
    bitmap = await createImageBitmap(file)
  } catch {
    return { problem: { kind: 'unreadable' } }
  }
  const side = Math.min(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = Math.min(SIDE, side)
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return { image: canvas.toDataURL('image/webp', 0.9) }
}
