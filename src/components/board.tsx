'use client'

import { useQuery } from '@tanstack/react-query'

import { Card } from '@/components/ui/card'
import { fetchJson } from '@/utils/fetch-json'
import {
  BOARD_COLUMNS,
  COLUMN_TITLES,
  formatIssueId,
} from '../../factory/store/issues'
import type { Board as BoardData, IssueRecord } from '../../factory/store/types'

const BOARD_QUERY_KEY = ['board'] as const

const POLL_MS = 5000

const IssueCard = ({ issue }: { issue: IssueRecord }) => (
  <Card size="sm" className="gap-1 px-3 py-3">
    <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
      <span className="font-mono">{formatIssueId(issue.id)}</span>
      <span className="truncate">{issue.repo}</span>
    </div>
    <p className="leading-snug font-medium">{issue.title}</p>
  </Card>
)

const Board = () => {
  const { data, error } = useQuery({
    queryKey: BOARD_QUERY_KEY,
    queryFn: () => fetchJson<BoardData>('/api/board'),
    refetchInterval: POLL_MS,
  })

  return (
    <div className="space-y-3">
      {error && (
        <p className="text-destructive text-sm">
          Couldn’t load the board: {error.message}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-5">
        {BOARD_COLUMNS.map((column) => {
          const issues = data?.[column] ?? []
          return (
            <section
              key={column}
              aria-label={COLUMN_TITLES[column]}
              className="bg-muted/40 flex flex-col gap-2 rounded-xl p-2"
            >
              <h2 className="flex items-center justify-between px-1 text-sm font-semibold">
                {COLUMN_TITLES[column]}
                <span className="text-muted-foreground font-normal">
                  {issues.length}
                </span>
              </h2>
              {issues.map((issue) => (
                <IssueCard key={issue.id} issue={issue} />
              ))}
            </section>
          )
        })}
      </div>
    </div>
  )
}

export { Board, BOARD_QUERY_KEY }
