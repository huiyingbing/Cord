export const MAX_PROGRESS_CHARS = 30
export const MAX_PROGRESS_WORDS = 15
export const MAX_STEPS = 20
export const MAX_HANDOFF_DETAILS_CHARS = 4_000
export const MAX_SHORT_TEXT_CHARS = 200

export function withinShortTextLimit(text: string) {
  return Array.from(text).length <= MAX_SHORT_TEXT_CHARS
}
