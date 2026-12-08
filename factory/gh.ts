import * as fs from 'node:fs'
import * as path from 'node:path'

import { run, type Log } from './shell'

// A thin wrapper over the `gh` CLI, with your own `gh auth login`. Every call
// about one repo names it through GH_REPO, so `gh` never guesses it from the
// remotes; only cross-repo calls such as `gh search` run without it.

/** A pull request. Issues live in the store; the factory never touches GitHub's. */
export type Target = {
  readonly kind: 'pr'
  readonly number: number | string
}

export type LabelChange = {
  readonly add?: readonly string[]
  readonly remove?: readonly string[]
}

export type Gh = {
  readonly repo: string
  text: (args: readonly string[], input?: string) => Promise<string>
  json: <T>(args: readonly string[]) => Promise<T>
  /** Removes are allowed to fail, as `|| true` was. Adds are not. */
  labels: (target: Target, change: LabelChange) => Promise<void>
  comment: (target: Target, body: string) => Promise<void>
}

const GH_TIMEOUT_MS = 5 * 60_000

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** Runs a step whose failure must not stop the ones after it. */
export const attempt = async (
  log: Log,
  what: string,
  step: () => Promise<unknown>,
): Promise<boolean> => {
  try {
    await step()
    return true
  } catch (error) {
    log.line(`${what} failed: ${errorText(error)}`)
    return false
  }
}

/** The screenshots in a dir, as `--attach` flags. */
export const attachFlags = (dir: string): string[] => {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.png'))
    .sort()
    .flatMap((name) => ['--attach', path.join(dir, name)])
}

/** Runs `gh` with your login. With a repo, every command is pointed at it. */
export const ghText = async (
  args: readonly string[],
  options: { readonly repo?: string; readonly input?: string } = {},
): Promise<string> => {
  const env = {
    ...process.env,
    ...(options.repo ? { GH_REPO: options.repo } : {}),
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
  }
  return (
    await run('gh', args, {
      env,
      input: options.input,
      timeoutMs: GH_TIMEOUT_MS,
    })
  ).stdout
}

export const createGh = (repo: string): Gh => {
  const text = (args: readonly string[], input?: string) =>
    ghText(args, { repo, input })
  const labels = async (target: Target, change: LabelChange) => {
    const id = String(target.number)
    for (const label of change.remove ?? []) {
      await text([target.kind, 'edit', id, '--remove-label', label]).catch(
        () => '',
      )
    }
    if (change.add?.length) {
      await text([target.kind, 'edit', id, '--add-label', change.add.join(',')])
    }
  }
  return {
    repo,
    text,
    json: async <T>(args: readonly string[]) =>
      JSON.parse(await text(args)) as T,
    labels,
    comment: async (target, body) => {
      await text(
        [target.kind, 'comment', String(target.number), '--body-file', '-'],
        body,
      )
    },
  }
}
