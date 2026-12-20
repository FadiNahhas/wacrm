/**
 * The support bot answers common questions with approved replies.
 *
 *   off      does nothing (default, and whenever a setting is missing)
 *   preview  records what it would answer; customers see no change
 *   live     replies, asks staff, and keeps the automations quiet
 */
export type SupportBotMode = 'preview' | 'live'

/** The mode for this account, or null when the bot is off for it. */
export function supportBotMode(accountId: string): SupportBotMode | null {
  const mode = process.env.SUPPORT_BOT_MODE?.trim()
  if (mode !== 'preview' && mode !== 'live') return null
  // The approved replies are about one publisher's books: no other tenant.
  if (!accountId || process.env.SUPPORT_BOT_ACCOUNT_ID?.trim() !== accountId) return null
  return mode
}
