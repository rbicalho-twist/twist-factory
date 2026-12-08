import { z } from 'zod'

import { fail, messageOf, parseBody } from '@/server/respond'
import { getStore } from '@/server/store'

export const dynamic = 'force-dynamic'

const NewIssueBody = z.object({
  repo: z.string().trim().min(1, 'Pick a repo.'),
  title: z.string().trim().min(1, 'Give the issue a title.'),
  description: z.string().trim(),
})

/** Files a new issue, always `ready`. */
export const POST = async (request: Request) => {
  const issue = await parseBody(request, NewIssueBody, 'Invalid issue.')
  if (issue instanceof Response) return issue
  try {
    return Response.json(getStore().createIssue(issue), { status: 201 })
  } catch (error) {
    return fail(400, messageOf(error))
  }
}
