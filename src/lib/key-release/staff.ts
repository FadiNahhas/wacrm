import { supabaseAdmin } from '@/lib/automations/admin-client'
import { engineSendText } from '@/lib/automations/meta-send'
import { closeSettledChat } from '@/lib/conversations/close'
import { KeySystemError, lookupKey, releaseKey } from './client'
import { keyReleaseConfig } from './config'
import { releasedReply } from './messages'
import { RELEASABLE_REASONS, type AskReason } from './rule'

/** A claim this old belongs to a request that died half-way. */
const STALE_CLAIM_MS = 2 * 60 * 1000

export interface OpenKeyRequest {
  id: string
  key: string
  reason: AskReason
  lastActivityAt: string | null
  requestedAt: string
  canRelease: boolean
}

const openFilter = () =>
  `status.eq.pending,and(status.in.(checking,releasing),updated_at.lt.${new Date(Date.now() - STALE_CLAIM_MS).toISOString()})`

// No reason means the bot stopped before it could save one.
const reasonOf = (reason: unknown) => (reason ?? 'error') as AskReason
const canRelease = (reason: unknown) => RELEASABLE_REASONS.includes(reasonOf(reason))

export async function listOpenKeyRequests(
  accountId: string,
  conversationId: string,
): Promise<OpenKeyRequest[]> {
  if (keyReleaseConfig(accountId)?.mode !== 'live') return []
  const { data, error } = await supabaseAdmin()
    .from('key_release_requests')
    .select('id, activation_key, reason, last_activity_at, requested_at')
    .eq('account_id', accountId)
    .eq('conversation_id', conversationId)
    .or(openFilter())
    .order('created_at', { ascending: true })
    .limit(20)
  if (error) throw new Error(error.message)
  return (data ?? []).map((row) => ({
    id: row.id as string,
    key: row.activation_key as string,
    reason: reasonOf(row.reason),
    lastActivityAt: row.last_activity_at as string | null,
    requestedAt: row.requested_at as string,
    canRelease: canRelease(row.reason),
  }))
}

export type StaffResult =
  | { result: 'released'; replied: boolean }
  | { result: 'dismissed' }
  | { result: 'gone' }
  | { result: 'failed'; code: string }

export async function decideKeyRequest(input: {
  accountId: string
  userId: string
  requestId: string
  action: 'release' | 'dismiss'
}): Promise<StaffResult> {
  const config = keyReleaseConfig(input.accountId)
  if (config?.mode !== 'live') return { result: 'gone' }
  const db = supabaseAdmin()
  // They decide on what they can see now.
  const seenUntil = new Date().toISOString()
  const save = (patch: Record<string, unknown>) =>
    db
      .from('key_release_requests')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', input.requestId)
      .eq('account_id', input.accountId)
  const decided = () => ({ decided_by: input.userId, decided_at: new Date().toISOString() })

  // Claim it in one statement, so two people cannot both act on it.
  const claim = input.action === 'dismiss' ? { status: 'dismissed', ...decided() } : { status: 'releasing' }
  const { data: row, error } = await save(claim)
    .or(openFilter())
    .select('activation_key, reason, conversation_id, contact_id')
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!row) return { result: 'gone' }
  if (input.action === 'dismiss') return { result: 'dismissed' }
  if (!canRelease(row.reason)) {
    await save({ status: 'pending' })
    return { result: 'failed', code: 'NOT_RELEASABLE' }
  }

  const key = row.activation_key as string
  try {
    const lookup = await lookupKey(config, key)
    // Already free, for example released in the admin panel: just reply.
    if (lookup.used) {
      await releaseKey(config, key, lookup.version, `WhatsApp request approved by staff (${input.userId}).`)
    }
  } catch (releaseError) {
    await save({ status: 'pending' })
    return {
      result: 'failed',
      code: releaseError instanceof KeySystemError ? releaseError.code : 'UNKNOWN',
    }
  }
  const { error: saveError } = await save({ status: 'released', ...decided() })
  if (saveError) console.error('[key-release] could not save the approval:', saveError.message)

  try {
    await engineSendText({
      accountId: input.accountId,
      userId: input.userId,
      conversationId: row.conversation_id as string,
      contactId: row.contact_id as string,
      text: releasedReply(1),
    })
  } catch (sendError) {
    console.error('[key-release] reply failed:', sendError instanceof Error ? sendError.message : sendError)
    return { result: 'released', replied: false }
  }
  await closeSettledChat(db, {
    accountId: input.accountId,
    conversationId: row.conversation_id as string,
    seenUntil,
    because: 'key_released',
    keys: [key],
  })
  return { result: 'released', replied: true }
}
