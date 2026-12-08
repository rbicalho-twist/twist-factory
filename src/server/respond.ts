import type { z } from 'zod'

import type { ApiError } from '@/server/api'
import { getStore } from '@/server/store'
import { parseIssueId } from '../../factory/store/issues'
import type { IssueRecord } from '../../factory/store/types'

/** An error response the client's `fetchJson` turns into a thrown message. */
export const fail = (status: number, error: string): Response =>
  Response.json({ error } satisfies ApiError, { status })

/** The message of anything thrown. */
export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** The issue a route's `[id]` param names, `LOC-42` or `42`, or a 404 response. */
export const issueFromParams = async (
  params: Promise<{ id: string }>,
): Promise<IssueRecord | Response> => {
  const id = parseIssueId((await params).id)
  const issue = id === undefined ? undefined : getStore().getIssue(id)
  return issue ?? fail(404, 'No such issue.')
}

/** A request's JSON body checked against `schema`, or a 400 response. */
export const parseBody = async <T>(
  request: Request,
  schema: z.ZodType<T>,
  fallback: string,
): Promise<T | Response> => {
  const parsed = schema.safeParse(await request.json().catch(() => null))
  return parsed.success
    ? parsed.data
    : fail(400, parsed.error.issues[0]?.message ?? fallback)
}
