import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixturePath = path.join(root, 'tests/fixtures/agent-evals.json')
const cases = JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
const reportPath = path.join(os.tmpdir(), `abpp-eval-report-${process.pid}.txt`)

process.stdout.write(`Loaded ${cases.length} recorded agent evaluation cases.\n`)
process.stdout.write('Replaying through the real orchestrator...\n\n')

const result = spawnSync(
  process.execPath,
  [
    path.join(root, 'node_modules/vitest/vitest.mjs'),
    'run',
    'tests/unit/eval-harness.test.ts',
    '--reporter=dot',
  ],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ABPP_EVAL_REPORT: reportPath },
  },
)

if (fs.existsSync(reportPath)) {
  process.stdout.write(fs.readFileSync(reportPath, 'utf-8'))
  fs.rmSync(reportPath, { force: true })
}

process.exit(result.status ?? 1)
