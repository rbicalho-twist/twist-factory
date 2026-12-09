# twist-factory

A software factory for our frontend repos. It has two parts:

- **The daemon**, in `factory/`. It runs in the background on a Mac, takes
  local issues from its SQLite store and `agent:review` PRs from every
  registered repo, and runs Claude Code agents to explore issues, implement
  them, review pull requests and work through specs. The operator manages
  repos from a CLI.
- **The dashboard**, the Next.js app at the root of this repo
  (`npm run dashboard`, on http://127.0.0.1:3000). It reads and writes the
  daemon's store: a board of every issue (Queue, In progress, Agent review,
  Needs human, Done), a dialog to file a new issue, and a side sheet to
  edit an issue, change its status (which is how you retry, park or close
  it), and read its activity, jobs and PR.

Issues live in the factory's store as `LOC-<id>`, never on GitHub. GitHub
stays the git host and the place PRs are opened, reviewed and merged.

## Quick start

You need macOS, Node 24+, `gh` logged in, Claude Code and `agent-browser`.
See [the factory doc](factory/docs/factory.md#prerequisites).

```sh
npm ci
npm run factory -- repo add acme/web        # register a repo you can write to (or use the dashboard's Settings)
npm run factory                             # watch it until Ctrl-C
npm run factory -- service install          # or run it in the background with launchd
```

Then start the dashboard (`npm run dashboard`), file an issue for that
repo, and watch its card move to Agent review as a draft PR appears, then to
Needs human, badged "Review PR", once the agent has reviewed it.

[`factory/docs/factory.md`](factory/docs/factory.md) covers the rest: the
CLI, the dashboard, local issues and their statuses, retries, the PR label
protocol, per-repo overrides, the files the
factory keeps, stopping and crashes, and what the agents can reach.

## Development

```sh
npm test         # the factory's unit tests (Vitest)
npm run lint     # typecheck and lint
npm run dashboard  # the dashboard, on http://127.0.0.1:3000
npm run dev      # the dashboard's dev server, on every interface
```

The app is Next.js 16, React 19, TypeScript, Tailwind 4, Shadcn with Base
UI, TanStack Query and Phosphor icons. The store's record types, which the
dashboard imports, are in `factory/store/types.ts`.
