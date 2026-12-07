import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { buildSelfReview } from '../../src/main/services/agent/self-review'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' })
}

describe('self review', () => {
  let repo: string

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-self-review-'))
  })

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true })
  })

  it('returns nothing when no files changed', async () => {
    expect(await buildSelfReview(repo, [])).toBe('')
  })

  it('summarizes a git working-tree change', async () => {
    git(repo, ['init'])
    git(repo, ['config', 'user.email', 'test@example.com'])
    git(repo, ['config', 'user.name', 'Test'])
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')
    git(repo, ['add', 'a.txt'])
    git(repo, ['commit', '-m', 'baseline'])
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n')

    const review = await buildSelfReview(repo, [path.join(repo, 'a.txt')])
    expect(review).toContain('a.txt')
    expect(review).toContain('1 file changed')
  })

  it('falls back when git is unavailable', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'x')
    const review = await buildSelfReview(repo, [path.join(repo, 'a.txt')])
    expect(review).toContain('1 file(s) changed')
  })
})
