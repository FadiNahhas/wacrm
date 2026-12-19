/**
 * The key-release bot frees an activation key that is stuck on an old
 * device, using the book key system's support API.
 *
 *   off      does nothing (default, and whenever a setting is missing)
 *   preview  looks keys up and records what it would do; no release, no
 *            reply, no alert
 *   live     releases, replies and asks staff
 */
export type KeyReleaseMode = 'off' | 'preview' | 'live'

export interface KeyReleaseConfig {
  mode: Exclude<KeyReleaseMode, 'off'>
  apiUrl: string
  token: string
}

/** Settings for this account, or null when the bot is off for it. */
export function keyReleaseConfig(accountId: string): KeyReleaseConfig | null {
  const mode = process.env.KEY_RELEASE_BOT_MODE?.trim()
  if (mode !== 'preview' && mode !== 'live') return null
  // One book key system belongs to one account: no other tenant may use it.
  if (!accountId || process.env.KEY_RELEASE_ACCOUNT_ID?.trim() !== accountId) return null
  const apiUrl = process.env.KEY_SYSTEM_API_URL?.trim().replace(/\/+$/, '')
  const token = process.env.KEY_SYSTEM_BOT_TOKEN?.trim()
  if (!apiUrl?.startsWith('https://') || !token) return null
  return { mode, apiUrl, token }
}
