import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { errorText } from './gh'
import { UsageError } from './registry'
import type { Settings } from './settings'
import { run, sleep } from './shell'

// `factory service …`: the daemon as a launchd agent, so it runs in the
// background, starts at login and comes back when it dies. The plist pins
// the factory home and the PATH of the shell that installed it, which must
// reach node, gh, claude and agent-browser. What the daemon writes to stdout
// and stderr, crashes included, goes to the daemon log in the factory home.
// launchd gives the daemon EXIT_TIMEOUT_S to clean up after SIGTERM (kill
// the job, park its item) before it sends SIGKILL.

export const SERVICE_LABEL = 'com.twistbioscience.factory'

export const EXIT_TIMEOUT_S = 120

export const SERVICE_USAGE = `Usage:
  factory service install     run the daemon in the background, at login, kept alive
  factory service uninstall   stop it and remove it
  factory service status      say whether it is installed, loaded and running`

export type ServicePlan = {
  readonly label: string
  readonly plistFile: string
  readonly workingDirectory: string
  readonly programArguments: readonly string[]
  readonly environment: Readonly<Record<string, string>>
  readonly logFile: string
}

/**
 * The PATH the service gets: the installing shell's, without the entries
 * `npm run` puts in front and without repeats.
 */
export const servicePath = (raw: string | undefined): string =>
  [
    ...new Set(
      (raw ?? '/usr/bin:/bin')
        .split(':')
        .filter(
          (dir) =>
            dir !== '' &&
            !dir.endsWith('/node_modules/.bin') &&
            !dir.includes('/@npmcli/run-script/'),
        ),
    ),
  ].join(':')

/** The settings the daemon reads, passed on to the service when set. */
const PASSED_ON = ['FACTORY_INTERVAL', 'FACTORY_CONCURRENCY'] as const

export const servicePlan = (
  settings: Pick<Settings, 'home' | 'root'>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ServicePlan => {
  const environment: Record<string, string> = {
    PATH: servicePath(env.PATH),
    FACTORY_HOME: settings.home,
  }
  for (const name of PASSED_ON) {
    const value = env[name]
    if (value) environment[name] = value
  }
  return {
    label: SERVICE_LABEL,
    plistFile: path.join(
      env.HOME ?? os.homedir(),
      'Library',
      'LaunchAgents',
      `${SERVICE_LABEL}.plist`,
    ),
    workingDirectory: settings.root,
    programArguments: [
      path.join(settings.root, 'node_modules', '.bin', 'tsx'),
      path.join(settings.root, 'factory', 'cli.ts'),
    ],
    environment,
    logFile: path.join(settings.home, 'daemon.log'),
  }
}

const escape = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

const str = (text: string, indent: string): string =>
  `${indent}<string>${escape(text)}</string>`

export const renderPlist = (plan: ServicePlan): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    str(plan.label, '  '),
    '  <key>WorkingDirectory</key>',
    str(plan.workingDirectory, '  '),
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...plan.programArguments.map((arg) => str(arg, '    ')),
    '  </array>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...Object.entries(plan.environment).flatMap(([name, value]) => [
      `    <key>${escape(name)}</key>`,
      str(value, '    '),
    ]),
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>ExitTimeOut</key>',
    `  <integer>${EXIT_TIMEOUT_S}</integer>`,
    '  <key>StandardOutPath</key>',
    str(plan.logFile, '  '),
    '  <key>StandardErrorPath</key>',
    str(plan.logFile, '  '),
    '</dict>',
    '</plist>',
    '',
  ].join('\n')

export type LoadedService = {
  /** launchd's word for it: `running`, `not running`, … */
  readonly state: string
  readonly pid: number | null
  /** Null until the daemon has exited once. */
  readonly lastExitCode: number | null
}

/** Reads the fields `factory service status` reports from `launchctl print`. */
export const parseLaunchctlPrint = (output: string): LoadedService => {
  const field = (name: string): string | undefined =>
    new RegExp(`^\\s*${name} = (.+)$`, 'mu').exec(output)?.[1]?.trim()
  const number = (raw: string | undefined): number | null => {
    const parsed = Number.parseInt(raw ?? '', 10)
    return Number.isFinite(parsed) ? parsed : null
  }
  return {
    state: field('state') ?? 'unknown',
    pid: number(field('pid')),
    lastExitCode: number(field('last exit code')),
  }
}

const domain = (): string => `gui/${process.getuid?.() ?? 501}`

const target = (plan: ServicePlan): string => `${domain()}/${plan.label}`

const loaded = async (plan: ServicePlan): Promise<LoadedService | null> => {
  try {
    const { stdout } = await run('launchctl', ['print', target(plan)])
    return parseLaunchctlPrint(stdout)
  } catch {
    return null
  }
}

/** Unloads the service if it is loaded. launchd sends the daemon SIGTERM, which stops it as Ctrl-C does. */
const unload = async (plan: ServicePlan): Promise<boolean> => {
  if (!(await loaded(plan))) return false
  await run('launchctl', ['bootout', target(plan)])
  // bootout can return before launchd has let go of the label, and a
  // bootstrap straight after it would fail.
  const until = Date.now() + (EXIT_TIMEOUT_S + 10) * 1000
  while ((await loaded(plan)) && Date.now() < until) await sleep(500)
  return true
}

export type ServiceDeps = {
  readonly settings: Settings
  readonly print: (text: string) => void
}

export const serviceCommand = async (
  { settings, print }: ServiceDeps,
  args: string[],
): Promise<void> => {
  const [action, ...extra] = args
  if (extra.length > 0) throw new UsageError(SERVICE_USAGE)
  const plan = servicePlan(settings)
  if (action === 'install') {
    if (!fs.existsSync(plan.programArguments[0])) {
      throw new Error(
        `${plan.programArguments[0]} is missing. Run npm install in ${settings.root} first.`,
      )
    }
    if (await unload(plan)) print(`Stopped the running ${plan.label}.`)
    fs.mkdirSync(path.dirname(plan.plistFile), { recursive: true })
    fs.mkdirSync(settings.home, { recursive: true })
    fs.writeFileSync(plan.plistFile, renderPlist(plan))
    try {
      await run('launchctl', ['bootstrap', domain(), plan.plistFile])
    } catch (error) {
      throw new Error(
        `Wrote ${plan.plistFile} but could not load it: ${errorText(error)}`,
      )
    }
    print(
      [
        `Installed and started ${plan.label}.`,
        `  plist  ${plan.plistFile}`,
        `  log    ${plan.logFile}`,
        `  PATH   ${plan.environment.PATH}`,
        'It starts at login and is restarted when it exits. Check it: factory service status',
      ].join('\n'),
    )
  } else if (action === 'uninstall') {
    const wasLoaded = await unload(plan)
    const hadPlist = fs.existsSync(plan.plistFile)
    fs.rmSync(plan.plistFile, { force: true })
    print(
      wasLoaded || hadPlist
        ? `Stopped and removed ${plan.label}.`
        : `${plan.label} is not installed.`,
    )
  } else if (action === 'status') {
    const installed = fs.existsSync(plan.plistFile)
    const service = await loaded(plan)
    if (!service) {
      print(
        installed
          ? `${plan.label} is installed (${plan.plistFile}) but not loaded. Load it: factory service install`
          : `${plan.label} is not installed. Install it: factory service install`,
      )
      return
    }
    const lines = [
      `${plan.label} is loaded: ${service.state}${service.pid === null ? '' : ` (pid ${service.pid})`}.`,
    ]
    if (service.lastExitCode !== null) {
      lines.push(`Last exit code: ${service.lastExitCode}.`)
    }
    if (!installed) lines.push(`Its plist ${plan.plistFile} is gone.`)
    lines.push(`Log: ${plan.logFile}`)
    print(lines.join('\n'))
  } else {
    throw new UsageError(SERVICE_USAGE)
  }
}
