import { describe, it, expect } from 'vitest'
import { isSensitivePath, redactSecrets } from '../../src/main/services/agent/sensitive'

describe('sensitive paths', () => {
  it('flags credential files', () => {
    expect(isSensitivePath('/ws/.env')).toBe(true)
    expect(isSensitivePath('/ws/.env.local')).toBe(true)
    expect(isSensitivePath('/ws/certs/server.pem')).toBe(true)
    expect(isSensitivePath('/home/u/.ssh/id_ed25519')).toBe(true)
    expect(isSensitivePath('/ws/.npmrc')).toBe(true)
  })

  it('allows ordinary source files', () => {
    expect(isSensitivePath('/ws/src/app.ts')).toBe(false)
    expect(isSensitivePath('/ws/README.md')).toBe(false)
    expect(isSensitivePath('/ws/package.json')).toBe(false)
  })
})

describe('redactSecrets', () => {
  it('redacts secret-shaped assignments', () => {
    const redacted = redactSecrets('API_KEY=abc123\nTOKEN: "xyz"\nPASSWORD=hunter22')
    expect(redacted).toContain('[REDACTED]')
    expect(redacted).not.toContain('abc123')
    expect(redacted).not.toContain('xyz')
    expect(redacted).not.toContain('hunter22')
  })

  it('leaves ordinary text alone', () => {
    expect(redactSecrets('const port = 3000')).toBe('const port = 3000')
  })
})
