import * as fs from 'node:fs'
import * as path from 'node:path'

import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

import {
  BOARD_COLUMNS,
  compareNeedsHuman,
  formatIssueId,
  ISSUE_STATUSES,
  STATUS_COLUMN,
} from './issues'
import type {
  ActivityKind,
  ActivityRecord,
  Board,
  BoardColumn,
  CommandKind,
  CommandRecord,
  EventLevel,
  EventRecord,
  IssueRecord,
  IssueStatus,
  ItemRef,
  JobKind,
  JobRecord,
  JobStatus,
  RepoOverrides,
  RepoRecord,
  RepoState,
} from './types'

export type * from './types'
export * from './issues'

// The factory's record of what it works and what it did, in SQLite in the
// factory home. This is the only module that writes SQL. The daemon is the
// only writer of jobs and events; the dashboard may add and remove repos and
// change their state (under the rules in `repos.ts`), queue commands, and
// create and edit issues and change their status.

export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE repos (
    repo TEXT PRIMARY KEY COLLATE NOCASE,
    state TEXT NOT NULL DEFAULT 'active'
      CHECK (state IN ('active', 'paused', 'disabled')),
    disabled_reason TEXT,
    install_command TEXT,
    test_command TEXT,
    build_command TEXT,
    dev_server_command TEXT,
    hook_check_command TEXT,
    extra_instructions TEXT,
    model TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    kind TEXT NOT NULL
      CHECK (kind IN ('review', 'implement', 'explore', 'spec')),
    items TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL CHECK (status IN
      ('queued', 'running', 'succeeded', 'failed', 'blocked', 'nothing-to-do')),
    started_at TEXT,
    finished_at TEXT,
    run_dir TEXT,
    outcome TEXT,
    seq INTEGER NOT NULL
  );
  CREATE INDEX jobs_repo ON jobs (repo, seq);
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
    message TEXT NOT NULL
  );
  CREATE INDEX events_job ON events (job_id, id);
  CREATE TABLE commands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('run-job')),
    repo TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT 'null',
    created_at TEXT NOT NULL,
    consumed_at TEXT,
    result TEXT
  );
  `,
  // 2: the daemon's own events (ticks, sweeps, start and stop) have no job.
  `
  CREATE TABLE events_v2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT REFERENCES jobs (id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
    message TEXT NOT NULL
  );
  INSERT INTO events_v2 (id, job_id, at, level, message)
    SELECT id, job_id, at, level, message FROM events;
  DROP TABLE events;
  ALTER TABLE events_v2 RENAME TO events;
  CREATE INDEX events_job ON events (job_id, id);
  `,
  // 3: job items say whether each is an issue or a PR. A review works one
  // PR; every other kind works issues.
  `
  UPDATE jobs SET items = (
    SELECT json_group_array(json_object(
      CASE jobs.kind WHEN 'review' THEN 'pr' ELSE 'issue' END,
      each.value
    ))
    FROM json_each(jobs.items) AS each
  );
  `,
  // 4: issues live in the store, not on GitHub. Ids are global across repos.
  `
  CREATE TABLE issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo TEXT NOT NULL COLLATE NOCASE,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('hold', 'explore', 'ready', 'spec',
      'queued', 'in-progress', 'in-review', 'blocked', 'needs-human', 'done',
      'wontfix', 'duplicate')),
    parent_id INTEGER REFERENCES issues (id),
    position INTEGER,
    depends_on TEXT NOT NULL DEFAULT '[]',
    duplicate_of INTEGER REFERENCES issues (id),
    pr_number INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    status_changed_at TEXT NOT NULL
  );
  CREATE INDEX issues_status ON issues (status, created_at);
  CREATE INDEX issues_status_changed ON issues (status_changed_at);
  CREATE INDEX issues_repo ON issues (repo, status);
  CREATE INDEX issues_parent ON issues (parent_id, position);
  CREATE TABLE issue_activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL REFERENCES issues (id),
    job_id TEXT REFERENCES jobs (id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('finding', 'status', 'error')),
    body TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX issue_activity_issue ON issue_activity (issue_id, id);
  `,
  // 5: `human-review`: the agent reviewed the PR and a person takes it from
  // there. SQLite can't alter a CHECK, so the table is rebuilt; the
  // migration runs with foreign keys off and checks them before it commits.
  `
  CREATE TABLE issues_v5 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo TEXT NOT NULL COLLATE NOCASE,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('hold', 'explore', 'ready', 'spec',
      'queued', 'in-progress', 'in-review', 'human-review', 'blocked',
      'needs-human', 'done', 'wontfix', 'duplicate')),
    parent_id INTEGER REFERENCES issues (id),
    position INTEGER,
    depends_on TEXT NOT NULL DEFAULT '[]',
    duplicate_of INTEGER REFERENCES issues (id),
    pr_number INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    status_changed_at TEXT NOT NULL
  );
  INSERT INTO issues_v5 SELECT id, repo, title, description, status,
    parent_id, position, depends_on, duplicate_of, pr_number, created_at,
    updated_at, status_changed_at FROM issues;
  UPDATE sqlite_sequence SET seq = max(seq,
    (SELECT seq FROM sqlite_sequence WHERE name = 'issues'))
    WHERE name = 'issues_v5';
  DROP TABLE issues;
  ALTER TABLE issues_v5 RENAME TO issues;
  CREATE INDEX issues_status ON issues (status, created_at);
  CREATE INDEX issues_status_changed ON issues (status_changed_at);
  CREATE INDEX issues_repo ON issues (repo, status);
  CREATE INDEX issues_parent ON issues (parent_id, position);
  `,
]

export const SCHEMA_VERSION = MIGRATIONS.length

const OVERRIDE_COLUMNS = {
  install: 'install_command',
  test: 'test_command',
  build: 'build_command',
  devServer: 'dev_server_command',
  hookCheck: 'hook_check_command',
} as const satisfies Record<keyof RepoOverrides, string>

type OverrideField = keyof typeof OVERRIDE_COLUMNS

export type NewRepo = {
  readonly repo: string
  readonly overrides?: RepoOverrides
  readonly extraInstructions?: string | null
  readonly model?: string | null
}

/** Fields left out stay as they are; fields set to null are cleared. */
export type RepoPatch = {
  readonly overrides?: { readonly [K in OverrideField]?: string | null }
  readonly extraInstructions?: string | null
  readonly model?: string | null
}

export type NewJob = {
  readonly id: string
  readonly repo: string
  readonly kind: JobKind
  readonly items: readonly ItemRef[]
  readonly runDir?: string
}

export type NewCommand = {
  readonly kind: CommandKind
  readonly repo: string
  readonly payload: unknown
}

export type NewIssue = {
  readonly repo: string
  readonly title: string
  readonly description: string
}

/** The status each kind of job claims issues from. */
const CLAIM_FROM = {
  implement: 'ready',
  explore: 'explore',
  spec: 'spec',
} as const satisfies Partial<Record<JobKind, IssueStatus>>

export type ClaimKind = keyof typeof CLAIM_FROM

/**
 * The issues in the status bound to `param`, in active repos: what a job may
 * claim. Shared by the claim and the listing, so they always agree.
 */
const waitingIssues = (param: string): string =>
  `FROM issues i JOIN repos r ON r.repo = i.repo
   WHERE i.status = ${param} AND r.state = 'active'`

export type NewActivity = {
  readonly issueId: number
  readonly jobId: string | null
  readonly kind: ActivityKind
  readonly body: string
}

export type NewSpecChild = {
  readonly title: string
  readonly description: string
  readonly position: number
  /** Positions of the siblings this child waits on. */
  readonly dependsOn: readonly number[]
}

/** How far back the board's Done column looks, unless asked for everything. */
const DONE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

const DONE_STATUSES = ISSUE_STATUSES.filter(
  (status) => STATUS_COLUMN[status] === 'done',
)

export type BoardFilter = {
  readonly repo?: string
  /** Every finished issue, not just the last 7 days'. */
  readonly allDone?: boolean
}

/** Fields left out stay as they are. */
export type IssuePatch = {
  readonly title?: string
  readonly description?: string
}

export type Store = {
  addRepo: (repo: NewRepo) => RepoRecord
  getRepo: (repo: string) => RepoRecord | undefined
  listRepos: () => RepoRecord[]
  removeRepo: (repo: string) => boolean
  setRepoState: (repo: string, state: RepoState, reason?: string) => void
  updateRepo: (repo: string, patch: RepoPatch) => void
  startJob: (job: NewJob) => void
  finishJob: (
    id: string,
    result: { readonly status: JobStatus; readonly outcome: string },
  ) => void
  getJob: (id: string) => JobRecord | undefined
  listJobs: (filter?: {
    readonly repo?: string
    readonly limit?: number
  }) => JobRecord[]
  /** The jobs that worked the issue, newest first. */
  listIssueJobs: (issueId: number) => JobRecord[]
  /** The newest job of each issue asked about. Issues no job worked are left out. */
  latestIssueJobs: (issueIds: readonly number[]) => Map<number, JobRecord>
  /** The jobs still running, newest first. */
  runningJobs: () => JobRecord[]
  /** Parks every job still `running` as blocked: the daemon that ran it is gone. Returns them. */
  abandonRunningJobs: (outcome: string) => JobRecord[]
  /** `jobId` null records one of the daemon's own events. */
  recordEvent: (
    jobId: string | null,
    level: EventLevel,
    message: string,
  ) => void
  listEvents: (jobId: string) => EventRecord[]
  /** The daemon's own events, newest first. */
  listDaemonEvents: (filter?: { readonly limit?: number }) => EventRecord[]
  enqueueCommand: (command: NewCommand) => CommandRecord
  getCommand: (id: number) => CommandRecord | undefined
  pendingCommands: () => CommandRecord[]
  /** Marks the command consumed, the first time, and records its result. Call again to update the result. */
  consumeCommand: (id: number, result: string) => void
  /** Always `ready`. Refuses a repo that is unknown or disabled. */
  createIssue: (issue: NewIssue) => IssueRecord
  getIssue: (id: number) => IssueRecord | undefined
  /** False, changing nothing, while the issue is `in-progress`: a running agent's input never changes under it. */
  editIssue: (id: number, patch: IssuePatch) => boolean
  /** Compare-and-set: moves the issue to `to` only if it is still `from`. True if this call won. */
  setIssueStatus: (id: number, from: IssueStatus, to: IssueStatus) => boolean
  /** Compare-and-set, like `setIssueStatus`: moves the issue to `duplicate`, pointing at `of`. */
  markIssueDuplicate: (id: number, from: IssueStatus, of: number) => boolean
  /**
   * Moves the oldest issue waiting for this kind of job, in an active repo,
   * to `in-progress`, and returns it. Undefined if there is none.
   */
  claimNextIssue: (
    kind: ClaimKind,
    filter?: { readonly repo?: string },
  ) => IssueRecord | undefined
  /** The issues `claimNextIssue` would take, in the order it would take them. Claims nothing. */
  listWaitingIssues: (kind: ClaimKind) => IssueRecord[]
  /** Every issue in `status`, whatever its repo's state, oldest first. */
  listIssuesInStatus: (status: IssueStatus) => IssueRecord[]
  /** The repo's issues not yet in the Done column, oldest first. */
  listOpenIssues: (repo: string) => IssueRecord[]
  setIssuePr: (id: number, prNumber: number) => void
  /** The issue PR `prNumber` in `repo` was opened for. The newest, should two claim it. */
  findIssueByPr: (repo: string, prNumber: number) => IssueRecord | undefined
  /** Files the children `queued`, in the spec's repo, all or none. Returns them in the order given. */
  createSpecChildren: (
    specId: number,
    children: readonly NewSpecChild[],
  ) => IssueRecord[]
  /** By position. */
  listSpecChildren: (specId: number) => IssueRecord[]
  /**
   * The repo's issues with a PR whose state decides their status:
   * `in-review`, `human-review`, or `blocked`. Oldest first.
   */
  listPrTrackIssues: (repo: string) => IssueRecord[]
  /**
   * Each column oldest first, except Needs human, which puts failures, then
   * decisions, then PRs to review, and Done, which shows the most recently
   * finished first and, unless asked for everything, only the last 7 days.
   */
  board: (filter?: BoardFilter) => Board
  /** Only the daemon writes activity. */
  appendActivity: (activity: NewActivity) => ActivityRecord
  /** Oldest first. */
  listActivity: (
    issueId: number,
    filter?: { readonly kinds?: readonly ActivityKind[] },
  ) => ActivityRecord[]
  close: () => void
}

type Row = Record<string, SQLInputValue>

const text = (value: SQLInputValue): string | null =>
  value === null || value === undefined ? null : String(value)

const toRepo = (row: Row): RepoRecord => {
  const overrides: Record<string, string> = {}
  for (const [field, column] of Object.entries(OVERRIDE_COLUMNS)) {
    const value = text(row[column])
    if (value !== null) overrides[field] = value
  }
  return {
    repo: String(row.repo),
    state: String(row.state) as RepoState,
    disabledReason: text(row.disabled_reason),
    overrides,
    extraInstructions: text(row.extra_instructions),
    model: text(row.model),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

const toJob = (row: Row): JobRecord => ({
  id: String(row.id),
  repo: String(row.repo),
  kind: String(row.kind) as JobKind,
  items: JSON.parse(String(row.items)) as ItemRef[],
  status: String(row.status) as JobStatus,
  startedAt: text(row.started_at),
  finishedAt: text(row.finished_at),
  runDir: text(row.run_dir),
  outcome: text(row.outcome),
})

const toEvent = (row: Row): EventRecord => ({
  id: Number(row.id),
  jobId: text(row.job_id),
  at: String(row.at),
  level: String(row.level) as EventLevel,
  message: String(row.message),
})

const toCommand = (row: Row): CommandRecord => ({
  id: Number(row.id),
  kind: String(row.kind) as CommandKind,
  repo: String(row.repo),
  payload: JSON.parse(String(row.payload)) as unknown,
  createdAt: String(row.created_at),
  consumedAt: text(row.consumed_at),
  result: text(row.result),
})

const int = (value: SQLInputValue): number | null =>
  value === null || value === undefined ? null : Number(value)

const toIssue = (row: Row): IssueRecord => ({
  id: Number(row.id),
  repo: String(row.repo),
  title: String(row.title),
  description: String(row.description),
  status: String(row.status) as IssueStatus,
  parentId: int(row.parent_id),
  position: int(row.position),
  dependsOn: JSON.parse(String(row.depends_on)) as number[],
  duplicateOf: int(row.duplicate_of),
  prNumber: int(row.pr_number),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
  statusChangedAt: String(row.status_changed_at),
})

const toActivity = (row: Row): ActivityRecord => ({
  id: Number(row.id),
  issueId: Number(row.issue_id),
  jobId: text(row.job_id),
  kind: String(row.kind) as ActivityKind,
  body: String(row.body),
  at: String(row.at),
})

const migrate = (db: DatabaseSync): void => {
  const { user_version: current } = db.prepare('PRAGMA user_version').get() as {
    user_version: number
  }
  // Off, so a migration can rebuild a table others point at. The pragma is
  // a no-op inside a transaction, hence out here; each migration checks the
  // keys itself before it commits.
  db.exec('PRAGMA foreign_keys = OFF')
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN')
    try {
      db.exec(MIGRATIONS[version])
      const broken = db.prepare('PRAGMA foreign_key_check').all()
      if (broken.length > 0) {
        throw new Error(
          `Migration ${version + 1} broke ${broken.length} foreign keys.`,
        )
      }
      db.exec(`PRAGMA user_version = ${version + 1}`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

export type StoreOptions = {
  /** The clock, for tests. */
  readonly now?: () => Date
}

export const openStore = (file: string, options: StoreOptions = {}): Store => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  // WAL lets the dashboard read while the daemon writes.
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA busy_timeout = 5000')
  migrate(db)
  db.exec('PRAGMA foreign_keys = ON')
  const clock = options.now ?? (() => new Date())
  const now = () => clock().toISOString()

  const getRepo = (repo: string): RepoRecord | undefined => {
    const row = db.prepare('SELECT * FROM repos WHERE repo = ?').get(repo)
    return row ? toRepo(row as Row) : undefined
  }

  const mustChange = (repo: string, changes: number | bigint): void => {
    if (Number(changes) === 0) throw new Error(`${repo} is not registered.`)
  }

  const getJob = (id: string): JobRecord | undefined => {
    const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id)
    return row ? toJob(row as Row) : undefined
  }

  const getIssue = (id: number): IssueRecord | undefined => {
    const row = db.prepare('SELECT * FROM issues WHERE id = ?').get(id)
    return row ? toIssue(row as Row) : undefined
  }

  const mustGetIssue = (id: number): IssueRecord => {
    const issue = getIssue(id)
    if (!issue) throw new Error(`${formatIssueId(id)} does not exist.`)
    return issue
  }

  return {
    addRepo: (entry) => {
      if (getRepo(entry.repo)) {
        throw new Error(`${entry.repo} is already registered.`)
      }
      const stamp = now()
      const overrides = entry.overrides ?? {}
      db.prepare(
        `INSERT INTO repos (repo, install_command, test_command, build_command,
           dev_server_command, hook_check_command, extra_instructions, model,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        entry.repo,
        overrides.install ?? null,
        overrides.test ?? null,
        overrides.build ?? null,
        overrides.devServer ?? null,
        overrides.hookCheck ?? null,
        entry.extraInstructions ?? null,
        entry.model ?? null,
        stamp,
        stamp,
      )
      return getRepo(entry.repo)!
    },

    getRepo,

    listRepos: () =>
      db
        .prepare('SELECT * FROM repos ORDER BY repo')
        .all()
        .map((row) => toRepo(row as Row)),

    removeRepo: (repo) =>
      Number(db.prepare('DELETE FROM repos WHERE repo = ?').run(repo).changes) >
      0,

    setRepoState: (repo, state, reason) => {
      const { changes } = db
        .prepare(
          'UPDATE repos SET state = ?, disabled_reason = ?, updated_at = ? WHERE repo = ?',
        )
        .run(state, state === 'disabled' ? (reason ?? null) : null, now(), repo)
      mustChange(repo, changes)
    },

    updateRepo: (repo, patch) => {
      const sets: string[] = []
      const values: SQLInputValue[] = []
      for (const [field, value] of Object.entries(patch.overrides ?? {})) {
        if (value === undefined) continue
        sets.push(`${OVERRIDE_COLUMNS[field as OverrideField]} = ?`)
        values.push(value)
      }
      if (patch.extraInstructions !== undefined) {
        sets.push('extra_instructions = ?')
        values.push(patch.extraInstructions)
      }
      if (patch.model !== undefined) {
        sets.push('model = ?')
        values.push(patch.model)
      }
      sets.push('updated_at = ?')
      values.push(now())
      const { changes } = db
        .prepare(`UPDATE repos SET ${sets.join(', ')} WHERE repo = ?`)
        .run(...values, repo)
      mustChange(repo, changes)
    },

    startJob: (job) => {
      db.prepare(
        `INSERT INTO jobs (id, repo, kind, items, status, started_at, run_dir, seq)
         VALUES (?, ?, ?, ?, 'running', ?, ?,
           (SELECT COALESCE(MAX(seq), 0) + 1 FROM jobs))`,
      ).run(
        job.id,
        job.repo,
        job.kind,
        JSON.stringify(job.items),
        now(),
        job.runDir ?? null,
      )
    },

    finishJob: (id, result) => {
      db.prepare(
        'UPDATE jobs SET status = ?, outcome = ?, finished_at = ? WHERE id = ?',
      ).run(result.status, result.outcome, now(), id)
    },

    getJob,

    listJobs: (filter = {}) => {
      const where =
        filter.repo === undefined ? '' : 'WHERE repo = ? COLLATE NOCASE'
      const params: SQLInputValue[] =
        filter.repo === undefined ? [] : [filter.repo]
      return db
        .prepare(`SELECT * FROM jobs ${where} ORDER BY seq DESC LIMIT ?`)
        .all(...params, filter.limit ?? -1)
        .map((row) => toJob(row as Row))
    },

    listIssueJobs: (issueId) =>
      db
        .prepare(
          `SELECT * FROM jobs j WHERE EXISTS (
             SELECT 1 FROM json_each(j.items) e
             WHERE json_extract(e.value, '$.issue') = ?
           ) ORDER BY seq DESC`,
        )
        .all(issueId)
        .map((row) => toJob(row as Row)),

    latestIssueJobs: (issueIds) => {
      const latest = new Map<number, JobRecord>()
      if (issueIds.length === 0) return latest
      const rows = db
        .prepare(
          `SELECT json_extract(e.value, '$.issue') AS item_issue, j.*
           FROM jobs j, json_each(j.items) e
           WHERE json_extract(e.value, '$.issue') IN (${issueIds.map(() => '?').join(', ')})
           ORDER BY j.seq DESC`,
        )
        .all(...issueIds)
      for (const row of rows) {
        const issueId = Number((row as Row).item_issue)
        if (!latest.has(issueId)) latest.set(issueId, toJob(row as Row))
      }
      return latest
    },

    runningJobs: () =>
      db
        .prepare(
          "SELECT * FROM jobs WHERE status = 'running' ORDER BY seq DESC",
        )
        .all()
        .map((row) => toJob(row as Row)),

    abandonRunningJobs: (outcome) => {
      const running = db
        .prepare("SELECT * FROM jobs WHERE status = 'running' ORDER BY seq")
        .all()
        .map((row) => toJob(row as Row))
      db.prepare(
        "UPDATE jobs SET status = 'blocked', outcome = ?, finished_at = ? WHERE status = 'running'",
      ).run(outcome, now())
      return running
    },

    recordEvent: (jobId, level, message) => {
      db.prepare(
        'INSERT INTO events (job_id, at, level, message) VALUES (?, ?, ?, ?)',
      ).run(jobId, now(), level, message)
    },

    listEvents: (jobId) =>
      db
        .prepare('SELECT * FROM events WHERE job_id = ? ORDER BY id')
        .all(jobId)
        .map((row) => toEvent(row as Row)),

    listDaemonEvents: (filter = {}) =>
      db
        .prepare(
          'SELECT * FROM events WHERE job_id IS NULL ORDER BY id DESC LIMIT ?',
        )
        .all(filter.limit ?? -1)
        .map((row) => toEvent(row as Row)),

    enqueueCommand: (command) => {
      const { lastInsertRowid } = db
        .prepare(
          'INSERT INTO commands (kind, repo, payload, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(
          command.kind,
          command.repo,
          JSON.stringify(command.payload ?? null),
          now(),
        )
      return toCommand(
        db
          .prepare('SELECT * FROM commands WHERE id = ?')
          .get(lastInsertRowid) as Row,
      )
    },

    getCommand: (id) => {
      const row = db.prepare('SELECT * FROM commands WHERE id = ?').get(id)
      return row ? toCommand(row as Row) : undefined
    },

    pendingCommands: () =>
      db
        .prepare('SELECT * FROM commands WHERE consumed_at IS NULL ORDER BY id')
        .all()
        .map((row) => toCommand(row as Row)),

    consumeCommand: (id, result) => {
      db.prepare(
        'UPDATE commands SET consumed_at = COALESCE(consumed_at, ?), result = ? WHERE id = ?',
      ).run(now(), result, id)
    },

    createIssue: (issue) => {
      const repo = getRepo(issue.repo)
      if (!repo) throw new Error(`${issue.repo} is not registered.`)
      if (repo.state === 'disabled') {
        throw new Error(`${repo.repo} is disabled.`)
      }
      const stamp = now()
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO issues (repo, title, description, status, created_at,
             updated_at, status_changed_at)
           VALUES (?, ?, ?, 'ready', ?, ?, ?)`,
        )
        .run(repo.repo, issue.title, issue.description, stamp, stamp, stamp)
      return mustGetIssue(Number(lastInsertRowid))
    },

    getIssue,

    editIssue: (id, patch) => {
      mustGetIssue(id)
      const { changes } = db
        .prepare(
          `UPDATE issues SET title = COALESCE(?, title),
             description = COALESCE(?, description), updated_at = ?
           WHERE id = ? AND status != 'in-progress'`,
        )
        .run(patch.title ?? null, patch.description ?? null, now(), id)
      return Number(changes) > 0
    },

    setIssueStatus: (id, from, to) =>
      Number(
        db
          .prepare(
            `UPDATE issues SET status = ?1, updated_at = ?2, status_changed_at = ?2
             WHERE id = ?3 AND status = ?4`,
          )
          .run(to, now(), id, from).changes,
      ) > 0,

    markIssueDuplicate: (id, from, of) =>
      Number(
        db
          .prepare(
            `UPDATE issues SET status = 'duplicate', duplicate_of = ?1,
               updated_at = ?2, status_changed_at = ?2
             WHERE id = ?3 AND status = ?4`,
          )
          .run(of, now(), id, from).changes,
      ) > 0,

    claimNextIssue: (kind, filter = {}) => {
      const from = CLAIM_FROM[kind]
      const inRepo = filter.repo === undefined ? '' : 'AND i.repo = ?'
      const params: SQLInputValue[] =
        filter.repo === undefined ? [] : [filter.repo]
      // One statement, so the pick and the compare-and-set are atomic.
      const row = db
        .prepare(
          `UPDATE issues SET status = 'in-progress', updated_at = ?1,
             status_changed_at = ?1
           WHERE status = ?2 AND id = (
             SELECT i.id ${waitingIssues('?2')} ${inRepo}
             ORDER BY i.created_at, i.id LIMIT 1
           )
           RETURNING *`,
        )
        .get(now(), from, ...params)
      return row ? toIssue(row as Row) : undefined
    },

    listWaitingIssues: (kind) =>
      db
        .prepare(`SELECT i.* ${waitingIssues('?')} ORDER BY i.created_at, i.id`)
        .all(CLAIM_FROM[kind])
        .map((row) => toIssue(row as Row)),

    listIssuesInStatus: (status) =>
      db
        .prepare(
          'SELECT * FROM issues WHERE status = ? ORDER BY created_at, id',
        )
        .all(status)
        .map((row) => toIssue(row as Row)),

    listOpenIssues: (repo) =>
      db
        .prepare(
          `SELECT * FROM issues
           WHERE repo = ? AND status NOT IN (${DONE_STATUSES.map(() => '?').join(', ')})
           ORDER BY created_at, id`,
        )
        .all(repo, ...DONE_STATUSES)
        .map((row) => toIssue(row as Row)),

    setIssuePr: (id, prNumber) => {
      const { changes } = db
        .prepare('UPDATE issues SET pr_number = ?, updated_at = ? WHERE id = ?')
        .run(prNumber, now(), id)
      if (Number(changes) === 0) mustGetIssue(id)
    },

    findIssueByPr: (repo, prNumber) => {
      const row = db
        .prepare(
          'SELECT * FROM issues WHERE repo = ? AND pr_number = ? ORDER BY id DESC LIMIT 1',
        )
        .get(repo, prNumber)
      return row ? toIssue(row as Row) : undefined
    },

    createSpecChildren: (specId, children) => {
      const spec = mustGetIssue(specId)
      const insert = db.prepare(
        `INSERT INTO issues (repo, title, description, status, parent_id,
           position, depends_on, created_at, updated_at, status_changed_at)
         VALUES (?1, ?2, ?3, 'queued', ?4, ?5, ?6, ?7, ?7, ?7) RETURNING *`,
      )
      db.exec('BEGIN')
      try {
        const created = children.map((child) =>
          toIssue(
            insert.get(
              spec.repo,
              child.title,
              child.description,
              specId,
              child.position,
              JSON.stringify(child.dependsOn),
              now(),
            ) as Row,
          ),
        )
        db.exec('COMMIT')
        return created
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },

    listSpecChildren: (specId) =>
      db
        .prepare(
          'SELECT * FROM issues WHERE parent_id = ? ORDER BY position, id',
        )
        .all(specId)
        .map((row) => toIssue(row as Row)),

    listPrTrackIssues: (repo) =>
      db
        .prepare(
          `SELECT * FROM issues WHERE repo = ? AND pr_number IS NOT NULL
             AND status IN ('in-review', 'human-review', 'blocked') ORDER BY id`,
        )
        .all(repo)
        .map((row) => toIssue(row as Row)),

    board: (filter = {}) => {
      const where: string[] = []
      const params: SQLInputValue[] = []
      if (filter.repo !== undefined) {
        where.push('repo = ?')
        params.push(filter.repo)
      }
      if (!filter.allDone) {
        const cutoff = new Date(clock().getTime() - DONE_WINDOW_MS)
        where.push(
          `(status NOT IN (${DONE_STATUSES.map(() => '?').join(', ')}) OR status_changed_at >= ?)`,
        )
        params.push(...DONE_STATUSES, cutoff.toISOString())
      }
      const issues = db
        .prepare(
          `SELECT * FROM issues ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY created_at, id`,
        )
        .all(...params)
        .map((row) => toIssue(row as Row))
      const columns = Object.fromEntries(
        BOARD_COLUMNS.map((column) => [column, [] as IssueRecord[]]),
      ) as Record<BoardColumn, IssueRecord[]>
      for (const issue of issues)
        columns[STATUS_COLUMN[issue.status]].push(issue)
      columns['needs-human'].sort(compareNeedsHuman)
      columns.done.sort(
        (a, b) =>
          b.statusChangedAt.localeCompare(a.statusChangedAt) || b.id - a.id,
      )
      return columns
    },

    appendActivity: (activity) =>
      toActivity(
        db
          .prepare(
            `INSERT INTO issue_activity (issue_id, job_id, kind, body, at)
             VALUES (?, ?, ?, ?, ?) RETURNING *`,
          )
          .get(
            activity.issueId,
            activity.jobId,
            activity.kind,
            activity.body,
            now(),
          ) as Row,
      ),

    listActivity: (issueId, filter = {}) => {
      const kinds = filter.kinds
      const byKind =
        kinds === undefined
          ? ''
          : `AND kind IN (${kinds.map(() => '?').join(', ') || 'NULL'})`
      return db
        .prepare(
          `SELECT * FROM issue_activity WHERE issue_id = ? ${byKind} ORDER BY id`,
        )
        .all(issueId, ...(kinds ?? []))
        .map((row) => toActivity(row as Row))
    },

    close: () => db.close(),
  }
}
