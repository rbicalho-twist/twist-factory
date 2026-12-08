import * as fs from 'node:fs'
import * as path from 'node:path'

// One factory per machine. Two would both pick the same label up. A lock
// left by a daemon that died is taken over.

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Takes the lock or throws. Returns the function that releases it. */
export const acquireLock = (home: string): (() => void) => {
  fs.mkdirSync(home, { recursive: true })
  const file = path.join(home, 'daemon.lock')
  const own = String(process.pid)
  try {
    fs.writeFileSync(file, own, { flag: 'wx' })
  } catch {
    const holder = Number.parseInt(fs.readFileSync(file, 'utf8'), 10)
    if (Number.isFinite(holder) && holder !== process.pid && isAlive(holder)) {
      throw new Error(
        `Another factory is running (pid ${holder}). Stop it first.`,
      )
    }
    fs.writeFileSync(file, own)
  }
  const release = () => {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === own) {
      fs.unlinkSync(file)
    }
  }
  process.on('exit', release)
  return release
}
