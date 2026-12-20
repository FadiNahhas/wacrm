/**
 * The support bot answers common questions with approved replies.
 *
 *   off      does nothing (default, and whenever a setting is missing)
 *   preview  records what it would answer; customers see no change
 *   live     replies, asks staff, and keeps the automations quiet
 */
export type SupportBotMode = 'preview' | 'live'

/**
 * The mode for this contact, or null when the bot is off for the account.
 * While the bot is in preview, the contacts in SUPPORT_BOT_LIVE_CONTACT_IDS
 * already get real answers, so it can be tried before customers see it.
 */
export function supportBotMode(accountId: string, contactId: string | null): SupportBotMode | null {
  const mode = process.env.SUPPORT_BOT_MODE?.trim()
  if (mode !== 'preview' && mode !== 'live') return null
  // The approved replies are about one publisher's books: no other tenant.
  if (!accountId || process.env.SUPPORT_BOT_ACCOUNT_ID?.trim() !== accountId) return null
  const liveContacts = process.env.SUPPORT_BOT_LIVE_CONTACT_IDS?.split(',').map((id) => id.trim())
  return contactId && liveContacts?.includes(contactId) ? 'live' : mode
}
