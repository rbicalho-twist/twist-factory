'use client'

import { useState } from 'react'

import { CircleNotchIcon } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'

import { IssueSheet } from '@/components/issue-sheet'
import { JobStatusLink } from '@/components/job-status'
import { PrLink } from '@/components/pr-link'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import type { BoardCard, BoardView, RepoOption } from '@/server/api'
import { fetchJson } from '@/utils/fetch-json'
import { paths } from '@/utils/paths'
import { BOARD_QUERY_KEY, POLL_MS, REPOS_QUERY_KEY } from '@/utils/query-keys'
import {
  BOARD_COLUMNS,
  COLUMN_TITLES,
  formatIssueId,
  humanBadge,
  statusBadgeIsRedundant,
} from '../../factory/store/issues'
import type { IssueStatus } from '../../factory/store/types'

/** A failure reads red, a decision grey, a PR to review in the primary colour. */
const HUMAN_BADGE_VARIANT: Partial<
  Record<IssueStatus, 'default' | 'secondary' | 'destructive'>
> = {
  'human-review': 'default',
  'needs-human': 'secondary',
  blocked: 'destructive',
}

const ALL_REPOS = '__all__'

const boardUrl = (repo: string | null, allDone: boolean): string => {
  const params = new URLSearchParams()
  if (repo) params.set('repo', repo)
  if (allDone) params.set('done', 'all')
  const query = params.toString()
  return query ? `/api/board?${query}` : '/api/board'
}

const IssueCard = ({
  card: { issue, latestJob, runningJob },
  onOpen,
}: {
  card: BoardCard
  onOpen: (id: number) => void
}) => {
  const badge = humanBadge(issue, latestJob)
  // A Needs human card's badge already says what the last job came to.
  const job = runningJob ?? (badge === null ? latestJob : null)
  return (
    <Card
      size="sm"
      role="button"
      tabIndex={0}
      onClick={() => onOpen(issue.id)}
      onKeyDown={(event) => {
        // Keys on nested links (repo, PR) belong to the link, not the card.
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen(issue.id)
        }
      }}
      className="hover:ring-foreground/20 focus-visible:ring-ring cursor-pointer gap-1.5 px-3 py-3 outline-none focus-visible:ring-2"
    >
      <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
        <span className="flex shrink-0 items-center gap-1">
          <span className="font-mono whitespace-nowrap">
            {formatIssueId(issue.id)}
          </span>
          {runningJob && (
            <CircleNotchIcon
              weight="bold"
              className="size-3 animate-spin"
              role="img"
              alt={`${runningJob.kind} running`}
            />
          )}
        </span>
        <a
          href={paths.gitHubRepo(issue.repo)}
          target="_blank"
          rel="noreferrer"
          title={issue.repo}
          onClick={(event) => event.stopPropagation()}
          className="min-w-0 truncate hover:underline"
        >
          {issue.repo.split('/').pop()}
        </a>
      </div>
      <p className="leading-snug font-medium">{issue.title}</p>
      <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
        {badge !== null && (
          <Badge variant={HUMAN_BADGE_VARIANT[issue.status]}>{badge}</Badge>
        )}
        {!statusBadgeIsRedundant(issue.status) && (
          <Badge variant="outline">{issue.status}</Badge>
        )}
        {issue.prNumber !== null && (
          <PrLink repo={issue.repo} prNumber={issue.prNumber} />
        )}
        {job && <JobStatusLink job={job} hideStatus={job === runningJob} />}
      </div>
    </Card>
  )
}

const BoardFilters = ({
  repo,
  onRepoChange,
  allDone,
  onAllDoneChange,
}: {
  repo: string | null
  onRepoChange: (repo: string | null) => void
  allDone: boolean
  onAllDoneChange: (allDone: boolean) => void
}) => {
  const repos = useQuery({
    queryKey: [...REPOS_QUERY_KEY, 'all'],
    queryFn: () => fetchJson<RepoOption[]>('/api/repos?all'),
  })
  const items = [
    { value: ALL_REPOS, label: 'All repos' },
    ...(repos.data ?? []).map(({ repo: name, state }) => ({
      value: name,
      label: state === 'active' ? name : `${name} (${state})`,
    })),
  ]
  return (
    <div className="flex flex-wrap items-center gap-4">
      <Select
        items={items}
        value={repo ?? ALL_REPOS}
        onValueChange={(value) =>
          onRepoChange(value === ALL_REPOS || !value ? null : value)
        }
      >
        <SelectTrigger aria-label="Filter by repo" className="min-w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Label className="text-muted-foreground font-normal">
        <Switch checked={allDone} onCheckedChange={onAllDoneChange} />
        {allDone ? 'All of Done' : 'Done: last 7 days'}
      </Label>
    </div>
  )
}

const Board = () => {
  const [repo, setRepo] = useState<string | null>(null)
  const [allDone, setAllDone] = useState(false)
  const [openIssue, setOpenIssue] = useState<number | null>(null)

  const { data, error } = useQuery({
    queryKey: [...BOARD_QUERY_KEY, repo, allDone],
    queryFn: () => fetchJson<BoardView>(boardUrl(repo, allDone)),
    refetchInterval: POLL_MS,
  })

  return (
    <div className="space-y-3">
      <BoardFilters
        repo={repo}
        onRepoChange={setRepo}
        allDone={allDone}
        onAllDoneChange={setAllDone}
      />
      {error && (
        <p className="text-destructive text-sm">
          Couldn’t load the board: {error.message}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-5">
        {BOARD_COLUMNS.map((column) => {
          const cards = data?.[column] ?? []
          return (
            <section
              key={column}
              aria-label={COLUMN_TITLES[column]}
              className="bg-muted/40 flex flex-col gap-2 rounded-xl p-2"
            >
              <h2 className="flex items-center justify-between px-1 text-sm font-semibold">
                {COLUMN_TITLES[column]}
                <span className="text-muted-foreground font-normal">
                  {cards.length}
                </span>
              </h2>
              {cards.map((card) => (
                <IssueCard
                  key={card.issue.id}
                  card={card}
                  onOpen={setOpenIssue}
                />
              ))}
            </section>
          )
        })}
      </div>
      <IssueSheet
        issueId={openIssue}
        onOpenIssue={setOpenIssue}
        onClose={() => setOpenIssue(null)}
      />
    </div>
  )
}

export { Board }
