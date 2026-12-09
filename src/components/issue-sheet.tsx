'use client'

import { useState } from 'react'

import { PencilSimpleIcon, PlayIcon } from '@phosphor-icons/react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'

import { JobStatusLink } from '@/components/job-status'
import { PrLink } from '@/components/pr-link'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import type { IssueDetail } from '@/server/api'
import { fetchJson } from '@/utils/fetch-json'
import { formatTime } from '@/utils/format-time'
import { BOARD_QUERY_KEY, issueQueryKey, POLL_MS } from '@/utils/query-keys'
import {
  formatIssueId,
  ISSUE_STATUSES,
  PR_STATUSES,
  runNowPayload,
} from '../../factory/store/issues'
import type {
  ActivityKind,
  CommandRecord,
  IssueRecord,
  IssueStatus,
} from '../../factory/store/types'

const ACTIVITY_VARIANT: {
  readonly [K in ActivityKind]: 'secondary' | 'outline' | 'destructive'
} = {
  finding: 'secondary',
  status: 'outline',
  error: 'destructive',
}

const refresh = (queryClient: QueryClient, id: number): void => {
  void queryClient.invalidateQueries({ queryKey: issueQueryKey(id) })
  void queryClient.invalidateQueries({ queryKey: BOARD_QUERY_KEY })
}

const Section = ({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) => (
  <section className="grid gap-2">
    <h3 className="text-sm font-semibold">{title}</h3>
    {children}
  </section>
)

const IssueLink = ({
  id,
  onOpen,
}: {
  id: number
  onOpen: (id: number) => void
}) => (
  <button
    type="button"
    className="font-mono hover:underline"
    onClick={() => onOpen(id)}
  >
    {formatIssueId(id)}
  </button>
)

/** Title and description, read-only until the operator edits them. */
const IssueText = ({
  issue,
  locked,
}: {
  issue: IssueRecord
  locked: boolean
}) => {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<{
    title: string
    description: string
    /** The issue's `updatedAt` when editing began. */
    from: string
  } | null>(null)

  const save = useMutation({
    mutationFn: (fields: { title: string; description: string }) =>
      fetchJson<IssueRecord>(`/api/issues/${issue.id}`, {
        method: 'PATCH',
        body: JSON.stringify(fields),
      }),
    onSuccess: () => setDraft(null),
    onSettled: () => refresh(queryClient, issue.id),
  })

  if (draft === null) {
    return (
      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Description</h3>
          <Button
            variant="outline"
            size="sm"
            disabled={locked}
            onClick={() => {
              save.reset()
              setDraft({
                title: issue.title,
                description: issue.description,
                from: issue.updatedAt,
              })
            }}
          >
            <PencilSimpleIcon />
            Edit
          </Button>
        </div>
        {issue.description ? (
          <p className="whitespace-pre-wrap">{issue.description}</p>
        ) : (
          <p className="text-muted-foreground">No description.</p>
        )}
      </div>
    )
  }

  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate({ title: draft.title, description: draft.description })
      }}
    >
      <div className="grid gap-2">
        <Label htmlFor="issue-title">Title</Label>
        <Input
          id="issue-title"
          value={draft.title}
          onChange={(event) =>
            setDraft({ ...draft, title: event.target.value })
          }
          required
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="issue-description">Description</Label>
        <Textarea
          id="issue-description"
          value={draft.description}
          onChange={(event) =>
            setDraft({ ...draft, description: event.target.value })
          }
          rows={10}
        />
      </div>
      {issue.updatedAt !== draft.from && (
        <p className="text-sm text-amber-600">
          {formatIssueId(issue.id)} changed while you were editing. Saving
          replaces its title and description with yours.
        </p>
      )}
      {locked && (
        <p className="text-muted-foreground text-sm">
          {formatIssueId(issue.id)} is in progress. It can’t be edited until its
          job finishes.
        </p>
      )}
      {save.error && (
        <p className="text-destructive text-sm">{save.error.message}</p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => setDraft(null)}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={locked || !draft.title.trim() || save.isPending}
        >
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  )
}

/** The status select and "Run now". */
const IssueControls = ({
  issue,
  locked,
}: {
  issue: IssueRecord
  locked: boolean
}) => {
  const queryClient = useQueryClient()

  const setStatus = useMutation({
    mutationFn: (to: IssueStatus) =>
      fetchJson<IssueRecord>(`/api/issues/${issue.id}/status`, {
        method: 'PUT',
        body: JSON.stringify({ from: issue.status, to }),
      }),
    // A lost compare-and-set leaves the issue as someone else set it: show it.
    onSettled: () => refresh(queryClient, issue.id),
  })

  const runNow = useMutation({
    mutationFn: () =>
      fetchJson<CommandRecord>(`/api/issues/${issue.id}/run`, {
        method: 'POST',
      }),
    onSettled: () => refresh(queryClient, issue.id),
  })

  const payload = runNowPayload(issue)
  const statusItems = ISSUE_STATUSES.map((status) => ({
    value: status,
    label: status,
  }))

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          items={statusItems}
          value={issue.status}
          disabled={locked || setStatus.isPending}
          onValueChange={(to) => {
            if (to && to !== issue.status) {
              runNow.reset()
              setStatus.mutate(to)
            }
          }}
        >
          <SelectTrigger aria-label="Status" className="min-w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {statusItems.map((item) => (
              <SelectItem
                key={item.value}
                value={item.value}
                // Only a job takes an issue in progress, and only its PR
                // puts it in review.
                disabled={
                  item.value === 'in-progress' || PR_STATUSES.has(item.value)
                }
              >
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          disabled={typeof payload === 'string' || runNow.isPending}
          title={typeof payload === 'string' ? payload : undefined}
          onClick={() => {
            setStatus.reset()
            runNow.mutate()
          }}
        >
          <PlayIcon />
          Run now
        </Button>
      </div>
      {locked && (
        <p className="text-muted-foreground text-sm">
          A job holds {formatIssueId(issue.id)}. Editing and status changes wait
          until it finishes.
        </p>
      )}
      {setStatus.error && (
        <p className="text-destructive text-sm">{setStatus.error.message}</p>
      )}
      {runNow.error && (
        <p className="text-destructive text-sm">{runNow.error.message}</p>
      )}
      {runNow.data && (
        <p className="text-muted-foreground text-sm">
          Queued command #{runNow.data.id}. The daemon picks it up on its next
          tick.
        </p>
      )}
    </div>
  )
}

const IssueBody = ({
  detail: { issue, activity, jobs },
  onOpenIssue,
}: {
  detail: IssueDetail
  onOpenIssue: (id: number) => void
}) => {
  const locked = issue.status === 'in-progress'
  return (
    <div className="grid gap-5 px-4 pb-6">
      <IssueControls key={issue.id} issue={issue} locked={locked} />
      <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {issue.prNumber !== null && (
          <span>
            PR <PrLink repo={issue.repo} prNumber={issue.prNumber} />
          </span>
        )}
        {issue.parentId !== null && (
          <span>
            Part of <IssueLink id={issue.parentId} onOpen={onOpenIssue} />
            {issue.position !== null && `, position ${issue.position}`}
          </span>
        )}
        {issue.duplicateOf !== null && (
          <span>
            Duplicate of{' '}
            <IssueLink id={issue.duplicateOf} onOpen={onOpenIssue} />
          </span>
        )}
        <span>Filed {formatTime(issue.createdAt)}</span>
      </div>
      <Separator />
      <IssueText key={issue.id} issue={issue} locked={locked} />
      <Separator />
      <Section title="Activity">
        {activity.length === 0 ? (
          <p className="text-muted-foreground">Nothing yet.</p>
        ) : (
          <ol className="grid gap-3">
            {activity.map((entry) => (
              <li key={entry.id} className="grid gap-1">
                <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant={ACTIVITY_VARIANT[entry.kind]}>
                    {entry.kind}
                  </Badge>
                  <span>{formatTime(entry.at)}</span>
                  {entry.jobId && (
                    <span className="font-mono">{entry.jobId}</span>
                  )}
                </div>
                <p className="bg-muted/40 rounded-md p-2 font-mono text-xs whitespace-pre-wrap">
                  {entry.body}
                </p>
              </li>
            ))}
          </ol>
        )}
      </Section>
      <Separator />
      <Section title="Jobs">
        {jobs.length === 0 ? (
          <p className="text-muted-foreground">No job has worked it yet.</p>
        ) : (
          <ul className="grid gap-2">
            {jobs.map((job) => (
              <li key={job.id} className="grid gap-0.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <JobStatusLink job={job} />
                  <span className="text-muted-foreground">
                    {formatTime(job.startedAt)}
                  </span>
                </div>
                <span className="text-muted-foreground font-mono text-xs">
                  {job.id}
                </span>
                {job.outcome && <p className="text-xs">{job.outcome}</p>}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}

/** Everything about one issue, beside the board. */
const IssueSheet = ({
  issueId,
  onOpenIssue,
  onClose,
}: {
  issueId: number | null
  onOpenIssue: (id: number) => void
  onClose: () => void
}) => {
  const { data, error } = useQuery({
    queryKey: issueQueryKey(issueId ?? 0),
    queryFn: () => fetchJson<IssueDetail>(`/api/issues/${issueId}`),
    enabled: issueId !== null,
    refetchInterval: POLL_MS,
  })
  const detail = data && data.issue.id === issueId ? data : undefined

  return (
    <Sheet
      open={issueId !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <SheetContent className="overflow-y-auto data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetDescription className="font-mono text-xs">
            {issueId !== null && formatIssueId(issueId)}
            {detail && ` · ${detail.issue.repo} · ${detail.issue.status}`}
          </SheetDescription>
          <SheetTitle className="pr-8">
            {detail?.issue.title ?? 'Loading…'}
          </SheetTitle>
        </SheetHeader>
        {error && (
          <p className="text-destructive px-4 text-sm">
            Couldn’t load the issue: {error.message}
          </p>
        )}
        {detail && <IssueBody detail={detail} onOpenIssue={onOpenIssue} />}
      </SheetContent>
    </Sheet>
  )
}

export { IssueSheet }
