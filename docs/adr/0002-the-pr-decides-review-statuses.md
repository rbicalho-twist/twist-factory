# The PR decides an issue's review statuses

A PR's open life used to be one status, `in-review`, whether the agent's review was queued, running, finished or failed. The board showed every open PR in In review, so a PR ready for a person looked the same as one the agent hadn't read yet, and a failed review showed nothing at all. We split it: `in-review` is the agent's turn, `human-review` is the person's, and a failed review moves the issue to `blocked`. The daemon's existing `gh pr list` poll reads each PR's draft flag and `agent:*` labels and moves the issue to match, every tick, so the PR on GitHub is the source of truth and the dashboard can't pick either review status by hand.

## Considered Options

- **Keep `in-review` and add a review state alongside it** that the board reads to choose a column. Dropped: a second field that picks the column is a hidden status, and everything else (compare-and-set moves, the docs, the status select) already speaks in statuses.
- **Record the review job's result on the issue.** Dropped: the review is a PR job, retried by putting `agent:review` back on GitHub, so the PR is where its result lives already.

## Consequences

- Every `in-review`, `human-review` and `blocked`-with-a-PR issue is polled, still at one `gh pr list` per repo.
- A manual move to `in-review` or `human-review` is refused, since the next poll would overwrite it. Moving an issue to `hold` or `wontfix` takes it out of the poll.
- A spec child whose review fails is `blocked`, so its dependants wait until the review is retried, where before they went ahead.
