import { describe, it, expect } from 'vitest'
import path from 'node:path'
import * as GitService from '../../src/main/services/git/git-service'

describe('GitService', () => {
  const repoRoot = path.resolve(__dirname, '../..')

  it('detects a valid git repository', async () => {
    const isRepo = await GitService.isRepository(repoRoot)
    expect(isRepo).toBe(true)
  })

  it('fetches git status with branch and change lists', async () => {
    const status = await GitService.getStatus(repoRoot)
    expect(status).not.toBeNull()
    if (status) {
      expect(typeof status.ahead).toBe('number')
      expect(typeof status.behind).toBe('number')
      expect(Array.isArray(status.staged)).toBe(true)
      expect(Array.isArray(status.unstaged)).toBe(true)
      expect(Array.isArray(status.untracked)).toBe(true)
    }
  })

  it('fetches diff content for tracked files', async () => {
    const diff = await GitService.getDiffContent(repoRoot, 'package.json', false)
    expect(diff).toHaveProperty('original')
    expect(diff).toHaveProperty('modified')
    expect(diff.exists).toBe(true)
  })

  it('discards untracked files and directories without throwing EISDIR', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-discard-test-'))
    try {
      await GitService.initRepository(tmpDir)

      // Test untracked file
      const testFile = path.join(tmpDir, 'untracked.txt')
      fs.writeFileSync(testFile, 'hello')
      await GitService.discardFile(tmpDir, 'untracked.txt')
      expect(fs.existsSync(testFile)).toBe(false)

      // Test untracked directory (like docs/)
      const testDir = path.join(tmpDir, 'docs')
      fs.mkdirSync(testDir)
      fs.writeFileSync(path.join(testDir, 'readme.md'), 'doc content')
      await GitService.discardFile(tmpDir, 'docs/')
      expect(fs.existsSync(testDir)).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('creates and restores turn-level checkpoints without moving HEAD', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-checkpoint-test-'))
    try {
      await GitService.initRepository(tmpDir)
      await GitService.runGit(tmpDir, ['config', 'user.name', 'Test User'])
      await GitService.runGit(tmpDir, ['config', 'user.email', 'test@example.com'])

      const file = path.join(tmpDir, 'feature.txt')
      fs.writeFileSync(file, 'initial content')
      await GitService.stageAllFiles(tmpDir)
      await GitService.commitChanges(tmpDir, 'initial commit')

      // Turn 1 change
      fs.writeFileSync(file, 'modified in turn 1')
      const checkpointHash = await GitService.createCheckpoint(tmpDir, 'sess_123', 1)
      expect(checkpointHash).not.toBeNull()
      expect(typeof checkpointHash).toBe('string')

      // Turn 2 introduces bad change
      fs.writeFileSync(file, 'bad content in turn 2')
      expect(fs.readFileSync(file, 'utf-8')).toBe('bad content in turn 2')

      // Roll back to Turn 1 checkpoint
      const restored = await GitService.restoreCheckpoint(tmpDir, 'sess_123', 1)
      expect(restored).toBe(true)
      expect(fs.readFileSync(file, 'utf-8')).toBe('modified in turn 1')

      // Clean up checkpoints
      await GitService.deleteSessionCheckpoints(tmpDir, 'sess_123')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
