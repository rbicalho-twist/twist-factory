# The factory

The factory is a daemon on your Mac that works GitHub repos for you. It
takes issues from its own store, which you fill and watch from the
dashboard, and `agent:review` labels on pull requests across every repo in
its registry, and runs a Claude Code agent for each job: explore an issue,
implement it, review a pull request, or work through a spec. One factory,
installed once, works all the registered repos. Target repos need nothing
factory-specific committed in them. GitHub stays the git host and the place
where PRs are opened, reviewed and merged; the factory never reads or writes
GitHub issues.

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

`repo remove` refuses while the repo still has work: an issue not yet in
Done (`done`, `wontfix` or `duplicate`), a running job, or a queued
command (a run-now the daemon hasn't taken yet). Finish or close that work first, or pause
the repo instead. Removing a repo leaves its clone in the factory home.

The dashboard's **Settings → Repos** page does the same: add, pause,
resume, re-check access and remove, under the same rules. Per-repo options
(`repo set`) are CLI-only for now.

A repo the factory finds it can no longer write to is disabled with the
reason, and the other repos keep working. Each startup checks again, and
re-enables a repo whose access is back. **Re-check access** on the Settings
page runs the same check on demand.

At startup, and on the first poll after a repo is registered, the daemon
creates any of its three PR labels (`agent:review`, `agent:in-progress`,
`agent:blocked`) the repo is missing. It creates no other labels, and leaves
the repo's existing labels alone.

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

Polling costs one `gh search prs` for `agent:review` per tick, however many
repos are registered, plus one `gh pr list` per repo with issues whose PR
decides their status.
When the search fails or looks stale, the factory lists each repo's PRs
instead.

## The dashboard

```sh
npm run dashboard    # http://127.0.0.1:3000
```

The dashboard is the Next.js app at the root of this checkout. It runs on
localhost with no auth, and reads and writes the same store the daemon
does, so what it shows is what the daemon is doing. It refreshes every five
seconds.

- **The board** has five columns, filtered by repo: Queue, In progress,
  Agent review, Needs human and Done. Done shows the last 7 days unless you
  switch on "All of Done". Each column says whose turn it is: Agent review
  is the agent's, Needs human is yours. Every Needs human card has a badge
  saying what it needs: **Implement failed**, **Explore failed**, **Spec
  failed** or **Review failed** for a failed job, **Needs decision** for a
  `needs-human` issue, and **Review PR** for a PR the agent has reviewed.
  Failures come first, then decisions, then PRs to review.
- **Settings** (the gear at the right of the header) manages the registry:
  see [Register repos](#register-repos).
- **New issue** asks for a repo (active or paused; disabled repos are left
  out), a title and a description, and files the issue as `ready`.
- **Clicking a card** opens a side sheet: edit the title and description,
  change the status, read the activity timeline, follow the jobs to their
  logs, and open the PR. Editing and the status select are locked while the
  issue is `in-progress`. `in-review` and `human-review` can't be picked:
  the PR decides them.

## Local issues

Every issue lives in the factory's store, never on GitHub. Each has a
global id shown as `LOC-<id>` (`LOC-42`), which can't be mistaken for a PR
number, and one status:

| Status         | Column       | Meaning                                                |
| -------------- | ------------ | ------------------------------------------------------ |
| `hold`         | Queue        | Parked by you. The factory leaves it alone.            |
| `explore`      | Queue        | Waiting for the repo's explore batch.                  |
| `ready`        | Queue        | Waiting for implement. New issues start here.          |
| `spec`         | Queue        | A spec with work left.                                 |
| `queued`       | Queue        | A spec child waiting its turn.                         |
| `in-progress`  | In progress  | A job holds it.                                        |
| `in-review`    | Agent review | Its PR is open, waiting for or under the agent review. |
| `human-review` | Needs human  | The agent reviewed its PR. Yours to review and merge.  |
| `blocked`      | Needs human  | A job, or the review of its PR, failed or was stopped. |
| `needs-human`  | Needs human  | Explore, or a spec child's closed PR, stopped here.    |
| `done`         | Done         | Its PR merged, or every spec child is done.            |
| `wontfix`      | Done         | Closed by you, or its PR closed unmerged.              |
| `duplicate`    | Done         | Explore found it duplicates another issue.             |

The factory takes the oldest waiting issue first. Every status change, by
the daemon or the dashboard, names the status it expects to replace, so
when you and the daemon change the same issue at once one wins and the
other notices: the daemon skips an issue you moved before it could claim
it. Issues are never deleted.

The factory writes what it does to an issue as **activity**, shown in the
side sheet: a `finding` is explore's output, which the implementer reads in
its ticket; a `status` is a progress note; an `error` is a failed job, with
its job id, the reason, the tail of its log and how to retry.

**To retry, set the issue back to its queue status from the dashboard:**
`ready` for an implement, `explore` for an explore, `spec` for a spec's
decompose, `queued` for a spec child. No GitHub access or CLI needed. Set it
to `hold` to park it, or `wontfix` to drop it.

### Implement

Implement work is every `ready` issue. The implement job claims the issue
(`ready` to `in-progress`), builds it on `agent/loc-<id>-<stamp>`, and opens
a draft PR labelled `agent:review` whose footer names the ticket (`Factory
ticket LOC-<id>`) with its title and description folded below. The issue
then records the PR and moves to `in-review`. A failed or interrupted job
moves it to `blocked` with an `error` entry.

The PR is the source of truth for every issue it belongs to that is
`in-review`, `human-review` or `blocked`. Each tick the daemon checks those
PRs, with one `gh pr list` per repo that has any, and moves each issue
where its PR says:

| The PR                                      | The issue      |
| ------------------------------------------- | -------------- |
| merged                                      | `done`         |
| closed without merging                      | `wontfix`      |
| closed without merging, on a spec child     | `needs-human`  |
| open, `agent:review` or `agent:in-progress` | `in-review`    |
| open, `agent:blocked`                       | `blocked`      |
| open, draft                                 | `in-review`    |
| open, ready for review                      | `human-review` |

Each move to `wontfix`, `needs-human`, `blocked` or `human-review` writes
a `status` entry saying why. An issue whose PR closed unmerged moves to
`wontfix`; set it back to `ready` to build it again. A spec child stays in
Needs human instead, since the rest of its spec may depend on it. A
`blocked` issue leaves only when its PR merges or asks for a review again,
since it may have failed a later job on top of an old PR. Pushing to a
reviewed PR leaves it in `human-review`; put `agent:review` back to have
the agent review it again, and the issue returns to `in-review`. To retry
a failed review, put `agent:review` back on the PR. Moving an issue off
the PR track (`hold`, `wontfix`) takes it out of the poll.

### Explore

Explore work is every `explore` issue in a repo, explored as one batch. The
job claims each (`explore` to `in-progress`), and the agent reads the batch,
the repo's other open issues and the code, and returns a plan. The factory
checks the plan, then records each issue's findings as a `finding` entry.
Screenshots stay in the job's run dir, where the findings point. An easy
call moves to `ready`; anything else to `needs-human`; a duplicate of a
batch issue or another open issue moves to `duplicate`, pointing at the
issue it duplicates. A refused plan or failed run moves the batch to
`blocked` with an `error` entry.

### Spec

A spec is an issue in `spec` status. Each turn moves the repo's first spec
with work on by one step. A spec with no children is decomposed: the job
claims it (`spec` to `in-progress`, so its description holds still), the
agent cuts it into an ordered queue, and the factory files each one as a
`queued` **spec child** with a `position` and the positions it depends on,
then sets the spec back to `spec`. Otherwise the job builds the frontier
child, the lowest-position `queued` one whose dependencies are all
`in-review`, `human-review` or `done`, exactly as implement builds a ready issue but on
`agent/spec-loc-<spec>-loc-<ticket>-<stamp>`, with a PR footer naming the
ticket and its spec. Once every child is `done` the spec moves to `done`;
while every child is at least in review there is nothing to do. A failed
decompose moves the spec to `blocked`, and a failed child build moves the
child to `blocked`, each with an `error` entry. The queue skips `blocked`,
`needs-human` and `hold` children, so the rest of the spec carries on.

## The label protocol

Labels drive the factory on pull requests only. Anyone with write access to
a repo can apply them.

| Label               | What it means                                                                                                                                                                                                                                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent:review`      | Asks for a review. Reviews from cold against `CODING_STANDARDS.md` and the ticket the PR was opened for, found in the store by PR number (none for a PR the factory did not open). Pushes fixes (never forced; a rejected push goes to a new branch and PR), posts the verdict and inline comments, marks the PR ready. Fork PRs are refused. |
| `agent:in-progress` | The review job holds the PR. It replaces `agent:review` when the job starts.                                                                                                                                                                                                                                                                  |
| `agent:blocked`     | The review failed. A comment says what went wrong: the job id, how to retry, and the tail of its log.                                                                                                                                                                                                                                         |

**To retry a review, put `agent:review` back.** No factory access needed.

The factory's status comments on PRs carry a hidden `<!-- factory:status -->`
marker, so they can be told apart from what people wrote.

## Priority

Jobs run in this order of priority across all repos: review, then implement,
then explore, then spec. Within one level the repos take turns, so a busy
repo cannot starve the others. After a job the daemon polls again at once,
so a chain (explore, implement, review) moves on without waiting.

## Run now, from the dashboard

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
any other work, oldest first. A command waits while the same item (or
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

| Path                     | What it is                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `factory.db`             | The store (SQLite): repos, issues and their activity, jobs, events, commands. The dashboard reads and writes it. |
| `factory.log`            | Every line the factory printed.                                                                                  |
| `daemon.log`             | The launchd service's stdout and stderr, crashes included.                                                       |
| `daemon.lock`            | One factory per machine. A lock left by a dead daemon is taken over.                                             |
| `clones/<owner>/<name>/` | The factory's own clone of each repo, fetched before every job.                                                  |
| `runs/<job id>/`         | A job's inputs, outputs (`pr-body.md`, `plan.json`, …), `evidence/` screenshots and `log.txt`.                   |
| `work/<job id>/`         | A job's worktree, detached at a commit fetched from `origin`.                                                    |
| `agent-gh-config/`       | The empty `gh` config the agents get.                                                                            |

The job id in a status comment or `error` entry names its run dir. A worktree is removed
when its job succeeds and kept for three days when it fails, so you can look
at what the agent left.

## Stopping, crashing, timing out

Ctrl-C (or SIGTERM, which `service uninstall` sends) kills the running job's
whole process tree, dev server included, moves its issue to `blocked` with
an `error` entry (or labels its PR `agent:blocked` with a comment), and
exits. A second Ctrl-C quits at once.
Under launchd the daemon gets two minutes to do that cleanup before launchd
kills it outright.

On startup, any issue a dead daemon left `in-progress` is moved to
`blocked` with an `error` entry, any PR it left `agent:in-progress` is moved
to `agent:blocked` with a comment, and its job record is marked blocked. The
factory never retries either on its own, because a job that took the daemon
down could do it again. Once you have looked, set the issue back to its
queue status on the dashboard, or put `agent:review` back on the PR.

Each job has a time limit covering setup and the agent run: explore,
implement and review 45 minutes, decompose 30, a spec child 60. The daemon
keeps the Mac awake with `caffeinate -i` while a job runs, but does nothing
while the Mac is asleep.

## What agents can reach

The agent runs as you, on your machine, with no sandbox. It starts with no
GitHub token in its environment, a logged-out `gh` (`GH_CONFIG_DIR` points at
an empty directory) and a `git` whose credential helpers are cleared, under
the `agent-factory[bot]` identity. The daemon does every push, comment and
label change. This slows a wandering agent down but does not stop a determined one, which
can still read your keychain. The real defence is who can reach an agent at
all. Issues come only from your local store, never from GitHub, only
collaborators can apply `agent:review`, no GitHub comment reaches an agent,
and the reviewer refuses fork PRs.

The agent scripts, prompts and skills come from this checkout, never from the
branch under review, so a pull request cannot rewrite its own reviewer. The
skills are linked into each worktree's `.claude/skills/` and listed in the
clone's `.git/info/exclude`, so they never reach a commit. Agents must pass
the repo's pre-commit hook (never `--no-verify`) and leave `.husky/` and
`.github/` alone.

Each agent's dev server gets a port of its own (`$PORT`, `$APP_URL`), so it
never collides with an `npm run dev` you have running.
