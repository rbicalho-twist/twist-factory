import { describe, expect, it } from 'vitest'

import {
  parseLaunchctlPrint,
  renderPlist,
  SERVICE_LABEL,
  servicePath,
  servicePlan,
} from './service'

const settings = {
  home: '/Users/op/.twist-factory',
  root: '/Users/op/Dev/twist-factory',
}

describe('servicePlan', () => {
  it('runs the daemon from the checkout with the current PATH, logging to the daemon log', () => {
    const plan = servicePlan(settings, {
      HOME: '/Users/op',
      PATH: '/opt/homebrew/bin:/usr/bin:/bin',
    })
    expect(plan).toEqual({
      label: 'com.twistbioscience.factory',
      plistFile:
        '/Users/op/Library/LaunchAgents/com.twistbioscience.factory.plist',
      workingDirectory: '/Users/op/Dev/twist-factory',
      programArguments: [
        '/Users/op/Dev/twist-factory/node_modules/.bin/tsx',
        '/Users/op/Dev/twist-factory/factory/cli.ts',
      ],
      environment: {
        PATH: '/opt/homebrew/bin:/usr/bin:/bin',
        FACTORY_HOME: '/Users/op/.twist-factory',
      },
      logFile: '/Users/op/.twist-factory/daemon.log',
    })
  })

  it("passes on the factory's other settings when they are set", () => {
    const plan = servicePlan(settings, {
      HOME: '/Users/op',
      PATH: '/usr/bin',
      FACTORY_INTERVAL: '60',
      FACTORY_CONCURRENCY: '',
    })
    expect(plan.environment).toEqual({
      PATH: '/usr/bin',
      FACTORY_HOME: '/Users/op/.twist-factory',
      FACTORY_INTERVAL: '60',
    })
  })
})

describe('servicePath', () => {
  it('drops what npm run adds to the PATH, and repeats', () => {
    expect(
      servicePath(
        [
          '/Users/op/Dev/twist-factory/node_modules/.bin',
          '/Users/op/node_modules/.bin',
          '/node_modules/.bin',
          '/Users/op/.nvm/versions/node/v24.1.0/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin',
          '/Users/op/.nvm/versions/node/v24.1.0/bin',
          '/opt/homebrew/bin',
          '',
          '/usr/bin',
          '/opt/homebrew/bin',
        ].join(':'),
      ),
    ).toBe(
      '/Users/op/.nvm/versions/node/v24.1.0/bin:/opt/homebrew/bin:/usr/bin',
    )
  })
})

describe('renderPlist', () => {
  it('writes a launchd agent that starts at load and is kept alive', () => {
    const xml = renderPlist(
      servicePlan(settings, { HOME: '/Users/op', PATH: '/usr/bin:/a&b' }),
    )
    expect(xml).toContain(
      `<key>Label</key>\n  <string>${SERVICE_LABEL}</string>`,
    )
    expect(xml).toContain(
      '<key>WorkingDirectory</key>\n  <string>/Users/op/Dev/twist-factory</string>',
    )
    expect(xml).toContain(
      '<key>EnvironmentVariables</key>\n  <dict>\n    <key>PATH</key>\n    <string>/usr/bin:/a&amp;b</string>\n    <key>FACTORY_HOME</key>\n    <string>/Users/op/.twist-factory</string>\n  </dict>',
    )
    expect(xml).toContain(
      '<key>ProgramArguments</key>\n  <array>\n    <string>/Users/op/Dev/twist-factory/node_modules/.bin/tsx</string>\n    <string>/Users/op/Dev/twist-factory/factory/cli.ts</string>\n  </array>',
    )
    expect(xml).toContain('<key>RunAtLoad</key>\n  <true/>')
    expect(xml).toContain('<key>KeepAlive</key>\n  <true/>')
    expect(xml).toContain('<key>ExitTimeOut</key>\n  <integer>120</integer>')
    expect(xml).toContain(
      '<key>StandardOutPath</key>\n  <string>/Users/op/.twist-factory/daemon.log</string>',
    )
    expect(xml).toContain(
      '<key>StandardErrorPath</key>\n  <string>/Users/op/.twist-factory/daemon.log</string>',
    )
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(
      true,
    )
  })
})

describe('parseLaunchctlPrint', () => {
  it('reads a running service', () => {
    const output = `gui/501/com.twistbioscience.factory = {
	active count = 1
	path = /Users/op/Library/LaunchAgents/com.twistbioscience.factory.plist
	state = running

	program = /Users/op/Dev/twist-factory/node_modules/.bin/tsx
	pid = 4242
	last exit code = (never exited)
}`
    expect(parseLaunchctlPrint(output)).toEqual({
      state: 'running',
      pid: 4242,
      lastExitCode: null,
    })
  })

  it('reads a loaded service that is waiting to be started again', () => {
    const output = `gui/501/com.twistbioscience.factory = {
	state = not running
	last exit code = 1
}`
    expect(parseLaunchctlPrint(output)).toEqual({
      state: 'not running',
      pid: null,
      lastExitCode: 1,
    })
  })
})
