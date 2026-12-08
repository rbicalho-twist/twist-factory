import { spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'

// Everything the factory runs goes through here: `gh`, `git`, `npm`, the
// agent. Each child gets a process group of its own, so a timeout or a
// Ctrl-C can kill it together with whatever it started (a dev server, a
// browser), and nothing outlives the job.

export type Log = {
  readonly file: string
  /** A notable step: printed, written to the job log and, through `onLine`, recorded as a job event. */
  line: (text: string, level?: LogLevel) => void
  /** Raw output from a command, for the job log only. */
  chunk: (text: string) => void
}

export type LogLevel = 'info' | 'warn' | 'error'

let factoryLog: string | undefined

/** Copies every `say` line to this file too: the factory's own log, in its home. */
export const setFactoryLog = (file: string): void => {
  factoryLog = file
}

export const say = (text: string): void => {
  const line = `[factory ${new Date().toISOString()}] ${text}\n`
  process.stdout.write(line)
  if (factoryLog) fs.appendFileSync(factoryLog, line)
}

export const createLog = (
  file: string,
  onLine?: (text: string, level: LogLevel) => void,
): Log => ({
  file,
  line: (text, level = 'info') => {
    say(text)
    fs.appendFileSync(file, `${text}\n`)
    onLine?.(text, level)
  },
  chunk: (text) => {
    process.stdout.write(text)
    fs.appendFileSync(file, text)
  },
})

export type RunOptions = {
  readonly cwd?: string
  readonly env?: NodeJS.ProcessEnv
  readonly input?: string
  /** Stream stdout and stderr into this log. */
  readonly log?: Log
  readonly timeoutMs?: number
}

export type RunResult = { readonly stdout: string; readonly stderr: string }

export class CommandError extends Error {
  constructor(
    message: string,
    readonly stdout: string,
    readonly stderr: string,
  ) {
    super(message)
  }
}

const running = new Set<ChildProcess>()

const killGroup = (child: ChildProcess, signal: NodeJS.Signals): void => {
  if (child.pid === undefined) return
  try {
    process.kill(-child.pid, signal)
  } catch {
    // Already gone.
  }
}

/** Kills every running child's process group: SIGTERM, then SIGKILL. */
export const killAll = (): void => {
  const children = [...running]
  for (const child of children) killGroup(child, 'SIGTERM')
  setTimeout(() => {
    for (const child of children) killGroup(child, 'SIGKILL')
  }, 10_000).unref()
}

const describe = (cmd: string, args: readonly string[]): string =>
  [cmd, ...args].join(' ').slice(0, 200)

/** SIGTERM after `ms`, then SIGKILL ten seconds later. */
const startTimer = (
  child: ChildProcess,
  ms: number | undefined,
  onFire: () => void,
): NodeJS.Timeout | undefined => {
  if (ms === undefined) return undefined
  return setTimeout(
    () => {
      onFire()
      killGroup(child, 'SIGTERM')
      setTimeout(() => killGroup(child, 'SIGKILL'), 10_000).unref()
    },
    Math.max(ms, 1),
  )
}

export const run = (
  cmd: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    running.add(child)
    const out = { stdout: '', stderr: '' }
    let timedOut = false
    const timer = startTimer(child, options.timeoutMs, () => {
      timedOut = true
    })
    const collect = (stream: 'stdout' | 'stderr') => (data: Buffer) => {
      out[stream] += data.toString()
      options.log?.chunk(data.toString())
    }
    child.stdout.on('data', collect('stdout'))
    child.stderr.on('data', collect('stderr'))
    child.on('error', (error) => {
      running.delete(child)
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code, signal) => {
      running.delete(child)
      clearTimeout(timer)
      if (code === 0) return resolve({ ...out })
      const why = timedOut
        ? 'timed out'
        : `exited with ${code ?? signal ?? 'unknown'}`
      const text = `\`${describe(cmd, args)}\` ${why}: ${out.stderr.trim().slice(-2000)}`
      reject(new CommandError(text, out.stdout, out.stderr))
    })
    child.stdin.end(options.input ?? '')
  })

export const succeeds = async (
  cmd: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<boolean> => {
  try {
    await run(cmd, args, options)
    return true
  } catch {
    return false
  }
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))
