'use client'

import { useState } from 'react'
import Link from 'next/link'

import { PlusIcon } from '@phosphor-icons/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { SelectableRepo } from '@/server/api'
import { fetchJson } from '@/utils/fetch-json'
import { paths } from '@/utils/paths'
import { BOARD_QUERY_KEY, REPOS_QUERY_KEY } from '@/utils/query-keys'
import type { IssueRecord } from '../../factory/store/types'

const repoLabel = ({ repo, state }: SelectableRepo) =>
  state === 'paused' ? `${repo} (paused)` : repo

const NewIssueDialog = () => {
  const [open, setOpen] = useState(false)
  const [repo, setRepo] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const queryClient = useQueryClient()

  const repos = useQuery({
    queryKey: REPOS_QUERY_KEY,
    queryFn: () => fetchJson<SelectableRepo[]>('/api/repos'),
    enabled: open,
  })

  const create = useMutation({
    mutationFn: () =>
      fetchJson<IssueRecord>('/api/issues', {
        method: 'POST',
        body: JSON.stringify({ repo, title, description }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BOARD_QUERY_KEY })
      setOpen(false)
      setTitle('')
      setDescription('')
    },
  })

  const items = (repos.data ?? []).map((entry) => ({
    value: entry.repo,
    label: repoLabel(entry),
  }))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) create.reset()
      }}
    >
      <DialogTrigger render={<Button />}>
        <PlusIcon />
        New issue
      </DialogTrigger>
      <DialogContent>
        <form
          className="grid gap-6"
          onSubmit={(event) => {
            event.preventDefault()
            create.mutate()
          }}
        >
          <DialogHeader>
            <DialogTitle>New issue</DialogTitle>
            <DialogDescription>
              Goes straight to the implement queue.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="new-issue-repo">Repo</Label>
              <Select items={items} value={repo} onValueChange={setRepo}>
                <SelectTrigger id="new-issue-repo" className="w-full">
                  <SelectValue
                    placeholder={
                      repos.isPending ? 'Loading repos…' : 'Pick a repo'
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {items.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {repos.data?.length === 0 && (
                <p className="text-muted-foreground text-xs">
                  No repos to file for. Add one in{' '}
                  <Link href={paths.settingsRepos()} className="underline">
                    Settings
                  </Link>
                  .
                </p>
              )}
            </div>
            <div className="grid gap-2">
              <Label htmlFor="new-issue-title">Title</Label>
              <Input
                id="new-issue-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                required
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="new-issue-description">Description</Label>
              <Textarea
                id="new-issue-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={8}
              />
            </div>
            {create.error && (
              <p className="text-destructive text-sm">{create.error.message}</p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="submit"
              disabled={!repo || !title.trim() || create.isPending}
            >
              {create.isPending ? 'Filing…' : 'File issue'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export { NewIssueDialog }
