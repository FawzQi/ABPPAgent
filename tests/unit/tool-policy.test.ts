import { describe, it, expect } from 'vitest'
import { isMutatingTool, isReadOnlyCommand } from '../../src/main/services/agent/tool-policy'

describe('tool-policy', () => {
  it('allows read-only inspection commands', () => {
    expect(isReadOnlyCommand('git status')).toBe(true)
    expect(isReadOnlyCommand('ls -la')).toBe(true)
    expect(isReadOnlyCommand('grep -rn foo src')).toBe(true)
    expect(isReadOnlyCommand('cat package.json')).toBe(true)
    expect(isReadOnlyCommand('rg TODO src')).toBe(true)
    expect(isReadOnlyCommand('npx tsc --noEmit')).toBe(true)
  })

  it('rejects mutating commands', () => {
    expect(isReadOnlyCommand('rm -rf src')).toBe(false)
    expect(isReadOnlyCommand('sed -i s/a/b/ file')).toBe(false)
    expect(isReadOnlyCommand('git checkout .')).toBe(false)
    expect(isReadOnlyCommand('npm install')).toBe(false)
    expect(isReadOnlyCommand('echo x > file')).toBe(false)
    expect(isReadOnlyCommand('find . -delete')).toBe(false)
    expect(isReadOnlyCommand('node build.js')).toBe(false)
  })

  it('classifies mutating tools', () => {
    expect(isMutatingTool('write_file')).toBe(true)
    expect(isMutatingTool('replace_file_content')).toBe(true)
    expect(isMutatingTool('apply_patch')).toBe(true)
    expect(isMutatingTool('read_file')).toBe(false)
    expect(isMutatingTool('run_command')).toBe(false)
  })
})
