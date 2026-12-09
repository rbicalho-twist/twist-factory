# twist-factory

A daemon that runs Claude Code agents against registered GitHub repos, and the local dashboard that queues and watches its work.

## Language

**Issue**:
A unit of work for the factory, kept in the factory's store and tied to one registered repo. Never a GitHub issue.
_Avoid_: Ticket (except for the text an agent reads), task, GitHub issue

**`LOC-` id**:
An **Issue**'s global id, shown as `LOC-42`, unique across every repo so it can't be confused with a PR number.
_Avoid_: Issue number

**Status**:
The single state an **Issue** is in, such as `ready`, `in-progress`, `in-review`, `human-review` or `blocked`. Each status sits in one dashboard column. Once an **Issue** has a PR, the PR decides whether it is `in-review`, `human-review` or `blocked`.
_Avoid_: Label, state

**Activity**:
An entry the factory writes on an **Issue**: a `finding` from explore, a `status` progress note, or an `error` from a failed job.
_Avoid_: Comment, event

**Spec**:
An **Issue** in `spec` status, which the factory decomposes into **Spec children** and builds one at a time.

**Spec child**:
An **Issue** filed by decomposing a **Spec**, with a position in its queue and the positions it depends on.
_Avoid_: Sub-issue, spec ticket

**Human review**:
The `human-review` **Status**: the agent reviewed the **Issue**'s PR and marked it ready, and a person reviews and merges it. Shown on the board as a "Review PR" badge in Needs human.
_Avoid_: Ready to merge, approved, reviewed

**Needs human**:
The board column for every **Issue** waiting on a person: `blocked`, `needs-human` and `human-review`. Its counterpart, Agent review, holds `in-review` issues waiting on the agent.
_Avoid_: Needs attention
