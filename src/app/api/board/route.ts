import type { NextRequest } from 'next/server'

import type { BoardCard, BoardView } from '@/server/api'
import { getStore } from '@/server/store'
import { BOARD_COLUMNS, runningJobOf } from '../../../../factory/store/issues'
import type { IssueRecord } from '../../../../factory/store/types'

export const dynamic = 'force-dynamic'

/** The board's columns, each card with its issue's latest job and the job running on it. `?repo=` filters; `?done=all` lifts the Done column's 7-day window. */
export const GET = (request: NextRequest) => {
  const params = request.nextUrl.searchParams
  const store = getStore()
  const board = store.board({
    repo: params.get('repo') || undefined,
    allDone: params.get('done') === 'all',
  })
  const latest = store.latestIssueJobs(
    BOARD_COLUMNS.flatMap((column) => board[column].map(({ id }) => id)),
  )
  const running = store.runningJobs()
  const card = (issue: IssueRecord): BoardCard => ({
    issue,
    latestJob: latest.get(issue.id) ?? null,
    runningJob: runningJobOf(issue, running),
  })
  const view: BoardView = {
    queue: board.queue.map(card),
    'in-progress': board['in-progress'].map(card),
    'in-review': board['in-review'].map(card),
    'needs-attention': board['needs-attention'].map(card),
    done: board.done.map(card),
  }
  return Response.json(view)
}
