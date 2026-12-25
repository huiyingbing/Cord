import { z } from 'zod'
import { EngineId } from './engine.js'

export const SEARCH_LIMIT = 50
export const SEARCH_EXCERPT = 120

export const SearchHit = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('workspace'), id: z.string().min(1), title: z.string() }),
  z.object({ kind: z.literal('work_item'), id: z.string().min(1), workspaceId: z.string().min(1), workspaceName: z.string(), title: z.string() }),
  z.object({
    kind: z.literal('artifact'),
    id: z.string().min(1),
    workItemId: z.string().min(1),
    workItemTitle: z.string(),
    title: z.string(),
    updatedAt: z.number()
  }),
  z.object({
    kind: z.literal('message'),
    id: z.string().min(1),
    conversationId: z.string().min(1),
    workItemId: z.string().min(1).nullable(),
    workItemTitle: z.string().nullable(),
    author: z.union([z.literal('user'), z.literal('assistant'), EngineId]),
    title: z.string(),
    createdAt: z.number()
  })
])
export type SearchHit = z.infer<typeof SearchHit>

export const SearchResult = z.object({
  hits: z.array(SearchHit),
  total: z.number().int().min(0),
  indexed: z.object({ messages: z.number().int().min(0), artifacts: z.number().int().min(0) })
})
export type SearchResult = z.infer<typeof SearchResult>
