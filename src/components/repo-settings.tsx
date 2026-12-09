'use client'

import { useState } from 'react'

import { PlusIcon, TrashIcon } from '@phosphor-icons/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { ManagedRepo } from '@/server/api'
import { fetchJson } from '@/utils/fetch-json'
import { paths } from '@/utils/paths'
import { POLL_MS, REPOS_QUERY_KEY } from '@/utils/query-keys'
import type { RepoRecord, RepoState } from '../../factory/store/types'

const MANAGED_REPOS_KEY = [...REPOS_QUERY_KEY, 'manage'] as const

type RepoAction = 'pause' | 'resume' | 'recheck'

/** The one state change each state offers. */
const STATE_ACTION: {
  readonly [S in RepoState]: { action: RepoAction; label: string }
} = {
  active: { action: 'pause', label: 'Pause' },
  paused: { action: 'resume', label: 'Resume' },
  disabled: { action: 'recheck', label: 'Re-check access' },
}

const STATE_BADGE: {
  readonly [S in RepoState]: React.ComponentProps<typeof Badge>['variant']
} = {
  active: 'secondary',
  paused: 'outline',
  disabled: 'destructive',
}

/** Refreshes every repo list: this page, the board's filter, the new-issue dialog. */
const useRefreshRepos = () => {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: REPOS_QUERY_KEY })
}

const AddRepoForm = () => {
  const [name, setName] = useState('')
  const refresh = useRefreshRepos()
  const add = useMutation({
    mutationFn: () =>
      fetchJson<RepoRecord>('/api/repos', {
        method: 'POST',
        body: JSON.stringify({ repo: name.trim() }),
      }),
    onSuccess: () => {
      setName('')
      void refresh()
    },
  })
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        add.mutate()
      }}
    >
      <Label htmlFor="add-repo">Add a repo</Label>
      <div className="flex gap-2">
        <Input
          id="add-repo"
          placeholder="owner/name"
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            add.reset()
          }}
          aria-invalid={add.isError || undefined}
          autoComplete="off"
          spellCheck={false}
        />
        <Button type="submit" disabled={!name.trim() || add.isPending}>
          <PlusIcon />
          {add.isPending ? 'Checking access…' : 'Add'}
        </Button>
      </div>
      {add.error ? (
        <p className="text-destructive text-sm">{add.error.message}</p>
      ) : (
        <p className="text-muted-foreground text-xs">
          Your gh login must be able to write to it. The factory starts working
          it on its next poll.
        </p>
      )}
    </form>
  )
}

const RemoveRepoButton = ({ repo }: { repo: ManagedRepo }) => {
  const [open, setOpen] = useState(false)
  const refresh = useRefreshRepos()
  const remove = useMutation({
    mutationFn: () =>
      fetchJson<null>(paths.repoApi(repo.repo), { method: 'DELETE' }),
    onSuccess: () => {
      setOpen(false)
      void refresh()
    },
    // The work may have changed since the page loaded: show the new blocker.
    onError: () => void refresh(),
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) remove.reset()
      }}
    >
      <DialogTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${repo.repo}`}
            disabled={repo.removeBlocker !== null}
          />
        }
      >
        <TrashIcon />
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove {repo.repo}?</DialogTitle>
          <DialogDescription>
            The factory stops working it. Its clone stays in the factory home.
          </DialogDescription>
        </DialogHeader>
        {remove.error && (
          <p className="text-destructive text-sm">{remove.error.message}</p>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? 'Removing…' : 'Remove'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const RepoRow = ({ repo }: { repo: ManagedRepo }) => {
  const refresh = useRefreshRepos()
  const { action, label } = STATE_ACTION[repo.state]
  const change = useMutation({
    mutationFn: () =>
      fetchJson<RepoRecord>(paths.repoApi(repo.repo), {
        method: 'PATCH',
        body: JSON.stringify({ action }),
      }),
    onSettled: () => void refresh(),
  })
  const problems = [repo.disabledReason, change.error?.message].filter(
    (text) => text != null,
  )
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <a
            href={paths.gitHubRepo(repo.repo)}
            target="_blank"
            rel="noreferrer"
            className="truncate font-medium hover:underline"
          >
            {repo.repo}
          </a>
          <Badge variant={STATE_BADGE[repo.state]}>{repo.state}</Badge>
        </div>
        {problems.map((text, index) => (
          <p key={index} className="text-destructive mt-1 text-xs">
            {text}
          </p>
        ))}
        {repo.removeBlocker && (
          <p className="text-muted-foreground mt-1 text-xs">
            Can’t remove yet: {repo.removeBlocker}
          </p>
        )}
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={change.isPending}
        onClick={() => change.mutate()}
      >
        {change.isPending && action === 'recheck' ? 'Checking…' : label}
      </Button>
      <RemoveRepoButton repo={repo} />
    </li>
  )
}

const RepoSettings = () => {
  const repos = useQuery({
    queryKey: MANAGED_REPOS_KEY,
    queryFn: () => fetchJson<ManagedRepo[]>('/api/repos?manage'),
    // Work finishing elsewhere can unblock Remove.
    refetchInterval: POLL_MS,
  })
  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-semibold">Repos</h3>
        <p className="text-muted-foreground text-sm">
          The GitHub repos the factory works. Pause one to stop new work
          starting in it.
        </p>
      </div>
      <AddRepoForm />
      {repos.isPending ? (
        <p className="text-muted-foreground text-sm">Loading repos…</p>
      ) : repos.error ? (
        <p className="text-destructive text-sm">{repos.error.message}</p>
      ) : repos.data.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-sm">
          No repos yet. Add one above to give the factory something to work.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {repos.data.map((repo) => (
            <RepoRow key={repo.repo} repo={repo} />
          ))}
        </ul>
      )}
    </div>
  )
}

export { RepoSettings }
