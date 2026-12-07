import path from 'node:path'

/**
 * Environment for child processes.
 *
 * A packaged Electron app can inherit a minimal PATH (especially on macOS)
 * that does not contain the user's Node/npm/git installation. Prepend the
 * common locations so `npm`, `git`, `tsc`, etc. resolve.
 */
export function getExtendedEnv(): NodeJS.ProcessEnv {
  const home = process.env.HOME || ''
  const extraPaths = [
    path.dirname(process.execPath),
    path.join(home, '.local/bin'),
    path.join(home, '.nvm/versions/node/current/bin'),
    path.join(home, '.volta/bin'),
    path.join(home, '.bun/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ]
  const currentPath = process.env.PATH || ''
  const newPath = `${extraPaths.join(path.delimiter)}${path.delimiter}${currentPath}`
  return { ...process.env, PATH: newPath }
}
