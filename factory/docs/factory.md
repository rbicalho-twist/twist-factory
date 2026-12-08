# The factory

The factory is a daemon on your Mac that works GitHub repos for you. It
watches labels on issues and pull requests across every repo in its registry
and runs a Claude Code agent for each job: explore an issue, implement it,
review a pull request, or work through a spec. One factory, installed once,
works all the registered repos. Target repos need nothing factory-specific
committed in them.

The code is in `factory/`. The agent scripts and their prompts are in
`factory/agent-workflows/`, the skills the agents get (`pr`, `code-review`)
are in `.agents/skills/`, and the agents' browser guide is
`factory/docs/agent-browser.md`.

## Prerequisites

macOS, and on your `PATH`:

- Node 24 or later
- `gh`, logged in (`gh auth login`) as someone with write access to the repos
- Claude Code (`npm install -g @anthropic-ai/claude-code`), run once to log in
- `agent-browser` (`npm install -g agent-browser && agent-browser install`)

Then install the factory's own dependencies in this checkout: `npm ci`.

The factory checks all of this when it starts and refuses to start, with a
line saying how to fix each problem. It never installs anything globally
itself.

## The CLI

Run it with `npm run factory -- <command>` from this checkout.

```sh
npm run factory                                   # watch every active repo until Ctrl-C
npm run factory -- run <owner/name> review <pr>   # run one job now, then exit
npm run factory -- run <owner/name> implement <LOC-n>   # a ready local issue, LOC-42 or 42
npm run factory -- run <owner/name> explore
npm run factory -- run <owner/name> spec [<LOC-n>]   # one step on a local spec, or the first with work
npm run factory -- repo add <owner/name> [options]
npm run factory -- repo set <owner/name> [options]
npm run factory -- repo remove|pause|resume <owner/name>
npm run factory -- repo list
npm run factory -- service install|uninstall|status
```

### Register repos

`repo add` checks that the repo exists and that your `gh` login can write to
it, then records it. The factory clones it into its home the first time a job
needs it, and never touches your own checkouts. `repo list` shows each repo's
state: active, paused, or disabled with the reason.

`repo pause` stops the factory taking new work in a repo and keeps its
settings; `repo resume` brings it back. Registry changes count from the
daemon's next poll, so there is no need to restart it.

A repo the factory finds it can no longer write to is disabled with the
reason, and the other repos keep working. Each startup checks again, and
re-enables a repo whose access is back.

At startup, and on the first poll after a repo is registered, the daemon
creates any of its labels the repo is missing, so collaborators can start
labelling straight away.

### Run in the background

```sh
npm run factory -- service install    # install and start the launchd agent
npm run factory -- service status     # installed? loaded? running, with its pid
npm run factory -- service uninstall  # stop it and remove it
```

`service install` writes `~/Library/LaunchAgents/com.twistbioscience.factory.plist`
and loads it. The daemon then starts at login and is restarted whenever it
exits. The plist records:

- this checkout as the working directory;
- the `PATH` of the shell you ran `install` from, which must reach `node`,
  `gh`, `claude` and `agent-browser`;
- `FACTORY_HOME`, and `FACTORY_INTERVAL` and `FACTORY_CONCURRENCY` if set;
- the daemon log, `<factory home>/daemon.log`, for its stdout and stderr.

Run `install` again after you change any of those (a new Node, a moved
checkout); it replaces the running service. Because launchd restarts the
daemon when it exits, one that cannot start (a missing tool, another
factory holding the lock) retries about every ten seconds. Check
`daemon.log` when `service status` shows it not running.

### Settings

| Variable              | Default            | What it is                                   |
| --------------------- | ------------------ | -------------------------------------------- |
| `FACTORY_HOME`        | `~/.twist-factory` | Where the factory keeps everything.          |
| `FACTORY_INTERVAL`    | `30`               | Seconds between polls when there is no work. |
| `FACTORY_CONCURRENCY` | `1`                | How many jobs run at once.                   |

Polling costs one `gh search` per factory label per tick, however many repos
are registered. When the search fails or looks stale, the factory lists each
repo instead.

## The label protocol

Collaborators drive the factory with labels. Any person with write access to
a repo can.

| Label on                       | Job                                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent:review`, a pull request | Reviews from cold against `CODING_STANDARDS.md` and the ticket the PR was opened for, found in the store by PR number (none for a PR the factory did not open). Pushes fixes (never forced; a rejected push goes to a new branch and PR), posts the verdict and inline comments, marks the PR ready. Fork PRs are refused. |

Implement work is not a label: it is every `ready` issue in the factory's
store, filed from the dashboard and shown as `LOC-<id>`. The implement job
claims the issue (`ready` to `in-progress`; an issue the operator moved
first is skipped), builds it on `agent/loc-<id>-<stamp>`, and opens a draft
PR labelled `agent:review` whose footer names the ticket (`Factory ticket
LOC-<id>`) with its title and description folded below. The issue then
records the PR and moves to `in-review`. A failed or interrupted job moves
it to `blocked`, with an `error` activity entry giving the job id, the
reason, the log tail and how to retry: set the issue back to `ready` on the
dashboard. Issues a dead daemon left `in-progress` are moved to `blocked`
the same way at startup.

Spec work is a `spec` issue in the store. Each turn moves the repo's first
spec with work on by one step. A spec with no children is decomposed: the
job claims it (`spec` to `in-progress`, so its description holds still),
the agent cuts it into an ordered queue, and the factory files each ticket
as a `queued` child with a `position` and the positions it depends on, then
sets the spec back to `spec`. Otherwise the job builds the frontier child,
the lowest-position `queued` one whose dependencies are all `in-review` or
`done`, exactly as implement builds a ready issue but on
`agent/spec-loc-<spec>-loc-<ticket>-<stamp>`, with a PR footer naming the
ticket and its spec. Once every child is `done` the spec moves to `done`;
while every child is at least in review there is nothing to do. A failed
decompose moves the spec to `blocked`, and a failed child build moves the
child to `blocked`, each with an `error` entry. The queue skips `blocked`,
`needs-human` and `hold` children: set one back to `queued` to put it back
in line, or the spec back to `spec` to decompose it again.

Explore work is not a label either: it is every `explore` issue in a repo,
explored as one batch. The job claims each (`explore` to `in-progress`),
and the agent reads the batch, the repo's other open issues and the code,
and returns a plan. The factory checks the plan, then records each issue's
findings as a `finding` activity entry, which the implementer later reads
in its ticket. Screenshots stay in the job's run dir, where the findings
point. An easy call moves to `ready`; anything else to `needs-human`; a
duplicate of a batch issue or another open issue moves to `duplicate`,
pointing at the issue it duplicates. A refused plan or failed run moves
the batch to `blocked` with an `error` entry: set the issues back to
`explore` on the dashboard to retry.

Each tick the daemon checks the PRs of `in-review` issues, with one `gh pr
list` per repo that has any. A merged PR moves its issue to `done`. One
closed without merging moves it to `needs-human`, with a `status` activity
entry saying so. An open PR leaves it in review.

Jobs run in this order of priority across all repos: review, then implement,
then explore, then spec. Within one level the repos take turns, so a busy
repo cannot starve the others. After a job the daemon polls again at once,
so a chain (explore, implement, review) moves on without waiting.

A job takes the trigger label off and puts `agent:in-progress` on. It ends by
putting on the next label, or `agent:blocked` with a comment saying what went
wrong: the job id, how to retry, and the tail of its log.

**To retry, put the trigger label back.** No factory access needed.

Factory status comments carry a hidden `<!-- factory:status -->` marker, so
no later agent reads them as part of a ticket. Comments reach an agent only
from people with write access to the repo.

### Run now, from the dashboard

The dashboard (or anything else that can write the store) queues a job by
inserting a `run-job` row in the `commands` table, with the repo and a
payload like `factory run` takes:

```json
{ "kind": "review", "pr": 12 }
{ "kind": "implement", "issue": 34 }
{ "kind": "explore" }
{ "kind": "spec" }
{ "kind": "spec", "issue": 56 }
```

An implement or spec payload's `issue` is a local id: `34` is `LOC-34`,
which must be `ready` (for implement) or `spec` (for spec) in that repo. A
spec payload without one works the repo's first spec with work.

The daemon reads pending commands on its next tick and runs them ahead of
any label-driven work, oldest first. A command waits while the same item (or
the same repo's explore or spec job) is already running. When its job starts
the command is marked consumed, so a job that takes the daemon down is not
run again; when the job ends its `result` says how it went and names the job
id. A command for a repo that is not registered, paused or disabled, a spec
the daemon would not pick, or a payload it cannot read is consumed with
`Rejected:` and the reason.

## Per-repo overrides

The defaults suit our Next.js and Vite stack. Override any of them per repo
with `repo add` or `repo set`; pass `""` to clear one.

| Option                  | Default                                                                       |
| ----------------------- | ----------------------------------------------------------------------------- |
| `--install <cmd>`       | `npm ci --no-audit --no-fund`                                                 |
| `--test <cmd>`          | `npm test`                                                                    |
| `--build <cmd>`         | `npm run build`                                                               |
| `--dev-server <cmd>`    | `npm run dev -- --port {{PORT}}`, plus `--strictPort` when the repo uses Vite |
| `--hook-check <cmd>`    | `test "$(git config core.hooksPath)" = .husky/_`                              |
| `--instructions <text>` | none; appended to every prompt for this repo's agents                         |
| `--model <id>`          | `claude-opus-5-5`                                                             |

The dev-server default is chosen from the repo's `package.json` on its
default branch, never from the branch under review.

## Files on disk

Everything lives in the factory home, `~/.twist-factory` by default:

| Path                     | What it is                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| `factory.db`             | The store (SQLite): repos, jobs, events, commands. The dashboard reads it.                     |
| `factory.log`            | Every line the factory printed.                                                                |
| `daemon.log`             | The launchd service's stdout and stderr, crashes included.                                     |
| `daemon.lock`            | One factory per machine. A lock left by a dead daemon is taken over.                           |
| `clones/<owner>/<name>/` | The factory's own clone of each repo, fetched before every job.                                |
| `runs/<job id>/`         | A job's inputs, outputs (`pr-body.md`, `plan.json`, …), `evidence/` screenshots and `log.txt`. |
| `work/<job id>/`         | A job's worktree, detached at a commit fetched from `origin`.                                  |
| `agent-gh-config/`       | The empty `gh` config the agents get.                                                          |

The job id in every status comment names its run dir. A worktree is removed
when its job succeeds and kept for three days when it fails, so you can look
at what the agent left.

## Stopping, crashing, timing out

Ctrl-C (or SIGTERM, which `service uninstall` sends) kills the running job's
whole process tree, dev server included, marks its item `agent:blocked` with
a comment, and exits. A second Ctrl-C quits at once.
Under launchd the daemon gets two minutes to do that cleanup before launchd
kills it outright.

On startup, anything a dead daemon left `agent:in-progress` is moved to
`agent:blocked`, and its job record is marked blocked. The factory never retries
it on its own, because a job that took the daemon down could do it again. Put the trigger
label back once you have looked.

Each job has a time limit covering setup and the agent run: explore,
implement and review 45 minutes, decompose 30, a spec ticket 60. The daemon
keeps the Mac awake with `caffeinate -i` while a job runs, but does nothing
while the Mac is asleep.

## What agents can reach

The agent runs as you, on your machine, with no sandbox. It starts with no
GitHub token in its environment, a logged-out `gh` (`GH_CONFIG_DIR` points at
an empty directory) and a `git` whose credential helpers are cleared, under
the `agent-factory[bot]` identity. The daemon does every push, comment and
label change. This slows a wandering agent down but does not stop a determined one, which
can still read your keychain. The real defence is who can reach an agent at
all. Only collaborators can apply labels, only comments from people with write
access reach an agent, and the reviewer refuses fork PRs.

The agent scripts, prompts and skills come from this checkout, never from the
branch under review, so a pull request cannot rewrite its own reviewer. The
skills are linked into each worktree's `.claude/skills/` and listed in the
clone's `.git/info/exclude`, so they never reach a commit. Agents must pass
the repo's pre-commit hook (never `--no-verify`) and leave `.husky/` and
`.github/` alone.

Each agent's dev server gets a port of its own (`$PORT`, `$APP_URL`), so it
never collides with an `npm run dev` you have running.
