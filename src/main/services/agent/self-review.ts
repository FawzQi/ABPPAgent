import { runGit } from '../git/git-service'

const MAX_SELF_REVIEW_CHARS = 2_000

/**
 * Pre-finish self-review: a bounded `git diff --stat` for the files the agent
 * touched, so the operator (and the model, when reprompted) can see the shape
 * of the change without reading every hunk.
 */
export async function buildSelfReview(
  workspacePath: string,
  files: string[],
): Promise<string> {
  if (!files.length) return ''
  const relative = files.map((file) => file.replace(`${workspacePath}/`, ''))
  const stat = await runGit(workspacePath, ['diff', '--stat', '--', ...relative])
  let text = stat.ok ? stat.stdout.trim() : ''
  if (!text) {
    const status = await runGit(workspacePath, ['status', '--porcelain', '--', ...relative])
    text = status.ok ? status.stdout.trim() : ''
  }
  if (!text) text = `${files.length} file(s) changed (git diff unavailable).`
  return text.length > MAX_SELF_REVIEW_CHARS
    ? `${text.slice(0, MAX_SELF_REVIEW_CHARS)}\n[diff --stat truncated]`
    : text
}
