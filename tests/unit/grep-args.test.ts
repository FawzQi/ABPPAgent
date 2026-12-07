import { describe, it, expect } from 'vitest'
import { buildGrepArgs } from '../../src/main/services/tools/grep-args'

describe('buildGrepArgs', () => {
  it('passes the query with -e and terminates options before the path', () => {
    const args = buildGrepArgs('-dangerous', 'src')
    const queryIndex = args.indexOf('-e')
    expect(queryIndex).toBeGreaterThan(-1)
    expect(args[queryIndex + 1]).toBe('-dangerous')
    expect(args).toContain('--')
    expect(args[args.indexOf('--') + 1]).toBe('src')
  })

  it('excludes heavy directories', () => {
    const args = buildGrepArgs('foo', '.')
    expect(args).toContain('--exclude-dir=node_modules')
    expect(args).toContain('--exclude-dir=.git')
  })
})
