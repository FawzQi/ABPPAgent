import { spawn, type ChildProcess } from 'node:child_process'
import { getExtendedEnv } from './env'

export interface BackgroundProcess {
  id: string
  name: string
  command: string
  cwd: string
  pid?: number
  startedAt: number
  exitCode?: number
  output: string
  proc?: ChildProcess
}

const MAX_BUFFER = 200_000
const processes = new Map<string, BackgroundProcess>()

/**
 * Background processes (dev servers, watchers). Kept separate from
 * `run_command` so a long-running process never blocks the agent loop.
 */
export const ProcessManager = {
  start(command: string, cwd: string, name?: string): BackgroundProcess {
    const id = `proc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const shell =
      process.env.SHELL || (process.platform === 'win32' ? 'powershell.exe' : '/bin/bash')
    const isUnix = process.platform !== 'win32'
    const proc = spawn(shell, ['-c', command], {
      cwd,
      env: getExtendedEnv(),
      detached: isUnix,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const record: BackgroundProcess = {
      id,
      name: name || command.slice(0, 60),
      command,
      cwd,
      pid: proc.pid,
      startedAt: Date.now(),
      output: '',
      proc,
    }

    const append = (chunk: string) => {
      record.output = (record.output + chunk).slice(-MAX_BUFFER)
    }
    proc.stdout?.on('data', (data) => append(data.toString()))
    proc.stderr?.on('data', (data) => append(data.toString()))
    proc.on('close', (code) => {
      record.exitCode = code ?? -1
      record.proc = undefined
    })
    proc.on('error', (err) => {
      record.output += `\n[process error: ${err.message}]`
      record.exitCode = -1
      record.proc = undefined
    })

    processes.set(id, record)
    return record
  },

  read(id: string, tailLines: number = 120): { found: boolean; process?: BackgroundProcess; text?: string } {
    const record = processes.get(id)
    if (!record) return { found: false }
    const lines = record.output.split('\n')
    const text = lines.slice(-Math.max(1, tailLines)).join('\n')
    return { found: true, process: record, text }
  },

  kill(id: string): boolean {
    const record = processes.get(id)
    if (!record || !record.proc) return false
    try {
      if (process.platform !== 'win32' && record.proc.pid) {
        process.kill(-record.proc.pid, 'SIGTERM')
      } else {
        record.proc.kill('SIGTERM')
      }
    } catch {
      try {
        record.proc.kill('SIGTERM')
      } catch {}
    }
    return true
  },

  list(): BackgroundProcess[] {
    return Array.from(processes.values())
  },

  killAll(): void {
    for (const record of processes.values()) {
      if (!record.proc) continue
      try {
        if (process.platform !== 'win32' && record.proc.pid) {
          process.kill(-record.proc.pid, 'SIGKILL')
        } else {
          record.proc.kill('SIGKILL')
        }
      } catch {}
    }
    processes.clear()
  },

  /** @internal test helper */
  _resetForTest(): void {
    processes.clear()
  },
}
