import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import { fail, messageOf } from '@/server/respond'
import { getStore } from '@/server/store'

export const dynamic = 'force-dynamic'

/** The job's `log.txt`, as plain text. */
export const GET = async (
  _request: Request,
  ctx: RouteContext<'/api/jobs/[id]/log'>,
) => {
  const { id } = await ctx.params
  const job = getStore().getJob(id)
  if (!job) return fail(404, `No job ${id}.`)
  if (!job.runDir) return fail(404, `Job ${id} kept no run dir.`)
  try {
    const log = await fs.readFile(path.join(job.runDir, 'log.txt'), 'utf8')
    return new Response(log, {
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  } catch (error) {
    return fail(404, `Job ${id} has no log: ${messageOf(error)}`)
  }
}
