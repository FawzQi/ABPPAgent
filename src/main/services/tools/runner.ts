import { spawn, type ChildProcess } from 'node:child_process'
import type { ToolResult } from '@shared/types'
import { getExtendedEnv } from './env'

export interface ProcessRunnerOptions {
  cwd: string
  onChunk?: (chunk: string) => void
  timeoutMs?: number
  signal?: AbortSignal
}

export class ProcessRunner {
  private activeProcesses = new Map<string, ChildProcess>()

  /**
   * Run command in child process and stream chunks.
   */
  async run(
    toolCallId: string,
    commandLine: string,
    options: ProcessRunnerOptions,
  ): Promise<ToolResult> {
    if (!commandLine || typeof commandLine !== 'string' || !commandLine.trim()) {
      return {
        toolCallId,
        name: 'run_command',
        output: 'Error: No valid CommandLine specified.',
        exitCode: 1,
        isError: true,
      }
    }

    const signal = options.signal
    // Abort before spawn: resolve immediately, never start the process.
    if (signal?.aborted) {
      return {
        toolCallId,
        name: 'run_command',
        output: '[Command aborted by user]',
        exitCode: -1,
        isError: true,
      }
    }

    const MAX_OUTPUT_BYTES = 2 * 1024 * 1024

    return new Promise((resolve) => {
      let outputBuffer = ''
      let chunkQueue = ''
      let chunkTimer: NodeJS.Timeout | null = null
      const timeout = options.timeoutMs || 120_000
      let timer: NodeJS.Timeout | null = null
      let settled = false

      const flushChunks = () => {
        if (chunkTimer) {
          clearTimeout(chunkTimer)
          chunkTimer = null
        }
        if (chunkQueue.length > 0 && options.onChunk) {
          const chunkToSend = chunkQueue
          chunkQueue = ''
          options.onChunk(chunkToSend)
        }
      }

      const handleChunk = (chunk: string) => {
        if (outputBuffer.length < MAX_OUTPUT_BYTES) {
          const remaining = MAX_OUTPUT_BYTES - outputBuffer.length
          outputBuffer += chunk.slice(0, remaining)
          if (chunk.length > remaining) {
            outputBuffer += '\n[Output truncated at 2MB limit]'
          }
        }
        if (options.onChunk) {
          chunkQueue += chunk
          if (!chunkTimer) {
            chunkTimer = setTimeout(flushChunks, 40)
          }
        }
      }

      const shell = process.env.SHELL || (process.platform === 'win32' ? 'powershell.exe' : '/bin/bash')
      const isUnix = process.platform !== 'win32'
      const proc = spawn(shell, ['-c', commandLine], {
        cwd: options.cwd,
        env: { ...getExtendedEnv(), FORCE_COLOR: '1' },
        detached: isUnix,
      })

      this.activeProcesses.set(toolCallId, proc)

      const killProc = () => {
        try {
          if (isUnix && proc.pid) {
            process.kill(-proc.pid, 'SIGTERM')
          } else {
            proc.kill('SIGTERM')
          }
        } catch {
          try {
            proc.kill('SIGTERM')
          } catch {}
        }
      }

      const finish = (result: ToolResult) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (chunkTimer) clearTimeout(chunkTimer)
        signal?.removeEventListener('abort', onAbort)
        this.activeProcesses.delete(toolCallId)
        resolve(result)
      }

      const onAbort = () => {
        killProc()
        finish({
          toolCallId,
          name: 'run_command',
          output: `${outputBuffer}\n[Command aborted by user]`,
          exitCode: -1,
          isError: true,
        })
      }

      signal?.addEventListener('abort', onAbort, { once: true })

      proc.stdout?.on('data', (data) => handleChunk(data.toString()))
      proc.stderr?.on('data', (data) => handleChunk(data.toString()))

      proc.on('close', (code) => {
        flushChunks()
        const exitCode = code ?? 0
        finish({
          toolCallId,
          name: 'run_command',
          output: outputBuffer,
          exitCode,
          isError: exitCode !== 0,
        })
      })

      proc.on('error', (err) => {
        flushChunks()
        finish({
          toolCallId,
          name: 'run_command',
          output: `${outputBuffer}\n[Error: ${err.message}]`,
          exitCode: 1,
          isError: true,
        })
      })

      timer = setTimeout(() => {
        flushChunks()
        killProc()
        finish({
          toolCallId,
          name: 'run_command',
          output: `${outputBuffer}\n[Process timed out after ${timeout}ms]`,
          exitCode: -1,
          isError: true,
        })
      }, timeout)
    })
  }

  /**
   * Terminate active process.
   */
  kill(toolCallId: string): boolean {
    const proc = this.activeProcesses.get(toolCallId)
    if (proc) {
      try {
        if (process.platform !== 'win32' && proc.pid) {
          process.kill(-proc.pid, 'SIGTERM')
        } else {
          proc.kill('SIGTERM')
        }
      } catch {
        try {
          proc.kill('SIGTERM')
        } catch {}
      }
      this.activeProcesses.delete(toolCallId)
      return true
    }
    return false
  }
}
