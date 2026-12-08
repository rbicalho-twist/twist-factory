import { z } from 'zod'

import type { ApiError } from '@/server/api'
import { getStore } from '@/server/store'

export const dynamic = 'force-dynamic'

const NewIssueBody = z.object({
  repo: z.string().trim().min(1, 'Pick a repo.'),
  title: z.string().trim().min(1, 'Give the issue a title.'),
  description: z.string().trim(),
})

const fail = (status: number, error: string) =>
  Response.json({ error } satisfies ApiError, { status })

/** Files a new issue, always `ready`. */
export const POST = async (request: Request) => {
  const parsed = NewIssueBody.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return fail(400, parsed.error.issues[0]?.message ?? 'Invalid issue.')
  }
  try {
    return Response.json(getStore().createIssue(parsed.data), { status: 201 })
  } catch (error) {
    return fail(400, error instanceof Error ? error.message : String(error))
  }
}
