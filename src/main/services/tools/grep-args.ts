const EXCLUDE_DIRS = [
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.turbo',
  'coverage',
  'out',
  '.cache',
  '.gitnexus',
  '.gemini',
  '.claude',
]

const EXCLUDE_FILES = [
  '*.map',
  '*.min.js',
  '*.min.css',
  '*.bundle.js',
  '*.lock',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
]

export interface GrepOptions {
  glob?: string
  context?: number
}

/**
 * Build grep arguments so the model-controlled query can never be parsed as an
 * option (`-e QUERY -- PATH`), and the `--` terminator prevents path/option
 * injection.
 */
export function buildGrepArgs(
  query: string,
  searchTarget: string,
  options: GrepOptions = {},
): string[] {
  const args = ['-rnEH']
  if (options.context && Number.isFinite(options.context) && options.context > 0) {
    args.push(`-C${Math.min(20, Math.floor(options.context))}`)
  }
  for (const dir of EXCLUDE_DIRS) args.push(`--exclude-dir=${dir}`)
  for (const file of EXCLUDE_FILES) args.push(`--exclude=${file}`)
  if (options.glob) args.push(`--include=${options.glob}`)
  args.push('-e', query, '--', searchTarget)
  return args
}
