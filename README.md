# twist-factory

A software factory for our frontend repos. It has two parts:

- **The daemon**, in `factory/`. It runs in the background on a Mac, watches
  GitHub labels across every registered repo, and runs Claude Code agents to
  explore issues, implement them, review pull requests and work through
  specs. Collaborators drive it with labels; the operator manages it from a
  CLI.
- **The dashboard** (coming later), the Next.js app at the root of this repo.
  It will read the daemon's SQLite store to show repos, jobs and their
  events, and write to it to pause a repo or queue a job to run now.

## Quick start

You need macOS, Node 24+, `gh` logged in, Claude Code and `agent-browser`.
See [the factory doc](factory/docs/factory.md#prerequisites).

```sh
npm ci
npm run factory -- repo add acme/web        # register a repo you can write to
npm run factory                             # watch its labels until Ctrl-C
npm run factory -- service install          # or run it in the background with launchd
```

Then file an issue for that repo from the dashboard (`npm run dashboard`)
and watch a draft PR appear.

[`factory/docs/factory.md`](factory/docs/factory.md) covers the rest: the
CLI, the label protocol and retries, per-repo overrides, the files the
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
