import { z } from 'zod'

export const WorkItemStatus = z.enum(['todo', 'in_progress', 'done'])
export type WorkItemStatus = z.infer<typeof WorkItemStatus>

export const WorkspaceStatus = z.enum(['active', 'delivered'])
export type WorkspaceStatus = z.infer<typeof WorkspaceStatus>
