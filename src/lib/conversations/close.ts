import type { SupabaseClient } from '@supabase/supabase-js'

/**
 *   key_released  the customer was told their key is free
 *   thanks        the customer only said thanks, goodbye or ok
 *   solved        the customer said it works now
 */
export type ClosingReason = 'key_released' | 'thanks' | 'solved'

const DAY_MS = 24 * 60 * 60 * 1000
/** What staff were asked about activation. A released key answers it. */
const ACTIVATION_ALERTS = ['key_release', 'still_stuck', 'key_photo']
const TYPED = ['text', 'interactive']

interface ClosingArgs {
  accountId: string
  conversationId: string
  /** Everything the customer sent up to here was dealt with. */
  seenUntil: string
  because: ClosingReason
  /** The released keys. */
  keys?: string[]
}

function must<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

/** Whether the customer still waits for the team, or sent a photo nobody answered. */
async function somethingIsOpen(db: SupabaseClient, args: ClosingArgs): Promise<boolean> {
  const { accountId, conversationId, because, keys = [] } = args
  const dayAgo = new Date(Date.now() - DAY_MS).toISOString()
  const [staff, alerts, requests, latest] = await Promise.all([
    db
      .from('messages')
      .select('created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'agent')
      .neq('status', 'failed')
      .order('created_at', { ascending: false })
      .limit(1),
    db
      .from('support_bot_replies')
      .select('choice, alert_reason, created_at')
      .eq('account_id', accountId)
      .eq('conversation_id', conversationId)
      .eq('mode', 'live')
      .not('alert_reason', 'is', null)
      .gt('created_at', dayAgo),
    db
      .from('key_release_requests')
      .select('activation_key, created_at')
      .eq('account_id', accountId)
      .eq('conversation_id', conversationId)
      .in('status', ['checking', 'pending', 'releasing']),
    db
      .from('messages')
      .select('sender_type, content_type, created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(20),
  ])

  const asked = must(alerts) ?? []
  // A reply from staff, or "it works now", ends what was open before it.
  const settledAt = Math.max(
    0,
    ...[...(must(staff) ?? []), ...asked.filter((row) => row.choice === 'solved')].map((row) =>
      Date.parse(row.created_at),
    ),
  )
  const stillOpen = (row: { created_at: string }) => Date.parse(row.created_at) > settledAt
  const released = because === 'key_released'

  if (asked.some((row) => stillOpen(row) && !(released && ACTIVATION_ALERTS.includes(row.alert_reason)))) {
    return true
  }
  if ((must(requests) ?? []).some((row) => stillOpen(row) && !keys.includes(row.activation_key))) return true
  if (released) return false

  const messages = must(latest) ?? []
  const lastAnswer = messages.findIndex((message) => message.sender_type !== 'customer')
  return (lastAnswer === -1 ? messages : messages.slice(0, lastAnswer)).some(
    (message) => !TYPED.includes(message.content_type),
  )
}

/**
 * Close a chat the bots finished with. It stays open while the customer waits
 * for the team about something else. A later message reopens it (see
 * `reopen.ts`). Best effort: never throws.
 */
export async function closeSettledChat(db: SupabaseClient, args: ClosingArgs): Promise<boolean> {
  try {
    if (args.because !== 'solved' && (await somethingIsOpen(db, args))) return false
    const closed = must(
      await db
        .from('conversations')
        .update({ status: 'closed', updated_at: new Date().toISOString() })
        .eq('id', args.conversationId)
        .eq('account_id', args.accountId)
        .neq('status', 'closed')
        // Checked in SQL, so a message that just came in cannot be buried.
        .lte('last_inbound_at', args.seenUntil)
        .select('id'),
    )
    return Boolean(closed?.length)
  } catch (error) {
    console.error('[conversations] could not close the chat:', error instanceof Error ? error.message : error)
    return false
  }
}
