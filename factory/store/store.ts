import * as fs from 'node:fs'
import * as path from 'node:path'

import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

import type {
  CommandKind,
  CommandRecord,
  EventLevel,
  EventRecord,
  ItemRef,
  JobKind,
  JobRecord,
  JobStatus,
  RepoOverrides,
  RepoRecord,
  RepoState,
} from './types'

export type * from './types'

// The factory's record of what it works and what it did, in SQLite in the
// factory home. This is the only module that writes SQL. The daemon is the
// only writer of jobs and events; the dashboard may change a repo's state and
// queue commands.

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

const migrate = (db: DatabaseSync): void => {
  const { user_version: current } = db.prepare('PRAGMA user_version').get() as {
    user_version: number
  }
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN')
    try {
      db.exec(MIGRATIONS[version])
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
  db.exec('PRAGMA foreign_keys = ON')
  migrate(db)
  const now = () => (options.now ?? (() => new Date()))().toISOString()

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

    close: () => db.close(),
  }
}
