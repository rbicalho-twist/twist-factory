# Issues live in the factory store, not on GitHub

The factory used to take its work from GitHub issues, driven by labels, which meant creating labels in every repo, filtering comments by write access, marking the factory's own comments, and following progress across ten repos. Only the operator files work, so we moved issues into the factory's SQLite store, with `LOC-<id>` ids and one status each, filed and watched from the local dashboard. GitHub stays the git host and the PR surface: PRs are opened, labelled `agent:review`, reviewed and merged there, and the factory makes no `gh issue` calls at all.

## Considered Options

- **Keep GitHub issues as the queue.** Dropped: it carries machinery for collaborators the operator doesn't need, and gives no single view across repos.
- **A per-repo choice between GitHub and local issues.** Dropped: two code paths for one job, and no repo needed GitHub issues.

## Consequences

- Collaborators can't file work for the factory any more; only someone with the dashboard can. Anyone with write access can still ask for a review with `agent:review`.
- Existing GitHub issues and labels in the target repos were left alone, not migrated.
- A reviewer on GitHub reads the ticket from the PR's footer (`Factory ticket LOC-<id>` and a folded copy of the ticket), since the issue itself isn't on GitHub.
