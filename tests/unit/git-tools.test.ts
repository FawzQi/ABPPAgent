import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { GitTools } from '../../src/main/services/tools/git-tools'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' })
}

describe('git tools', () => {
  let repo: string

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-git-tools-'))
    git(repo, ['init'])
    git(repo, ['config', 'user.email', 'test@example.com'])
    git(repo, ['config', 'user.name', 'Test'])
  })

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true })
  })

  it('reports status and diffs', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')
    const status = await GitTools.status('call_status', repo)
    expect(status.isError).toBe(false)
    expect(status.output).toContain('a.txt')

    git(repo, ['add', 'a.txt'])
    git(repo, ['commit', '-m', 'baseline'])

    fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n')
    const diff = await GitTools.diff('call_diff', repo, 'a.txt')
    expect(diff.isError).toBe(false)
    expect(diff.output).toContain('-one')
    expect(diff.output).toContain('+two')
  })

  it('commits all changes when no files are given', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')
    const commit = await GitTools.commit('call_commit', repo, 'initial commit')
    expect(commit.isError).toBe(false)
    const log = git(repo, ['log', '--oneline'])
    expect(log).toContain('initial commit')
  })

  it('commits only the specified files', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n')
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n')
    const commit = await GitTools.commit('call_commit_files', repo, 'only a', ['a.txt'])
    expect(commit.isError).toBe(false)
    const status = git(repo, ['status', '--porcelain'])
    expect(status).not.toContain('a.txt')
    expect(status).toContain('b.txt')
    const show = git(repo, ['show', '--name-only', '--pretty=format:'])
    expect(show).toContain('a.txt')
    expect(show).not.toContain('b.txt')
  })

  it('rejects an empty commit message', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n')
    const commit = await GitTools.commit('call_commit_empty', repo, '   ')
    expect(commit.isError).toBe(true)
    expect(commit.output).toContain('message is required')
  })
})
