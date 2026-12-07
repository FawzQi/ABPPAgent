import path from 'node:path'

const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.git-credentials',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'credentials',
  'secrets',
])

const SENSITIVE_EXT = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'])

/**
 * True when a path is a credential/secret file the agent must not read and
 * (critically) must not ship to a third-party web chat model.
 */
export function isSensitivePath(absPath: string): boolean {
  const base = path.basename(absPath).toLowerCase()
  const ext = path.extname(absPath).toLowerCase()
  const parts = absPath.split(path.sep).map((part) => part.toLowerCase())

  if (SENSITIVE_BASENAMES.has(base) || base.startsWith('.env.')) return true
  if (SENSITIVE_EXT.has(ext)) return true
  if (parts.includes('.ssh') || parts.includes('.aws') || parts.includes('.gnupg')) return true
  return false
}

const SECRET_ASSIGNMENT =
  /(\b(?:api[_-]?key|secret|token|password|passwd|authorization|bearer|private[_-]?key|access[_-]?key)\b\s*[:=]\s*)(['"]?)([^\s'"]{3,})\2/gi

/** Redact secret-shaped assignments before tool output is sent to the model. */
export function redactSecrets(text: string): string {
  return text.replace(SECRET_ASSIGNMENT, (_match, prefix: string, quote: string) => {
    return `${prefix}${quote}[REDACTED]${quote}`
  })
}
