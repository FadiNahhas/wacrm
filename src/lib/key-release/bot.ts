import { supabaseAdmin } from '@/lib/automations/admin-client'
import { extractLabeledActivationKeys } from '@/lib/automations/activation-key'
import { engineSendText } from '@/lib/automations/meta-send'
import { closeSettledChat } from '@/lib/conversations/close'
import { alertStaff } from '@/lib/support/staff-alert'
import { KeySystemError, lookupKey, releaseKey } from './client'
import { keyReleaseConfig, type KeyReleaseConfig } from './config'
import { ASK_REASON_TEXT, releasedReply } from './messages'
import { decideRelease, type KeyDecision } from './rule'

/** Expired marketing copies are a different problem: releasing cannot fix it. */
const MARKETING_COPY = /النسخة\s+التسويقية/

export interface InboundKeyRequest {
  accountId: string
  /** Account member recorded as the author of the bot's reply. */
  userId: string
  conversationId: string
  contactId: string
  /** `messages.id` of the customer's message. */
  messageId: string
  text: string
  receivedAt: string
  /** Keys sent without a label, when the conversation shows they need freeing. */
  unlabeledKeys?: string[]
}

/**
 *   none         not a key request, or nothing was done about it
 *   settled      fully dealt with: nothing else should answer
 *   needs_staff  staff were asked, and the customer has not been told
 */
export type KeyRequestResult = 'none' | 'settled' | 'needs_staff'

export const mentionsMarketingCopy = (text: string): boolean => MARKETING_COPY.test(text)

/** Messages that belong to the key-release bot or that it leaves alone on purpose. */
export function hasLabeledKeyOrMarketingCopy(text: string): boolean {
  return MARKETING_COPY.test(text) || extractLabeledActivationKeys(text).length > 0
}

type Outcome = KeyDecision | { action: 'released'; lastActivityAt: string }

const errorCode = (error: unknown) =>
  error instanceof KeySystemError ? error.code : error instanceof Error ? error.message : String(error)

async function decide(config: KeyReleaseConfig, key: string, receivedAt: string) {
  const lookup = await lookupKey(config, key)
  return { lookup, decision: decideRelease(lookup, new Date(receivedAt), new Date()) }
}

async function resolveKey(config: KeyReleaseConfig, key: string, receivedAt: string): Promise<Outcome> {
  try {
    for (let attempt = 0; ; attempt++) {
      const { lookup, decision } = await decide(config, key, receivedAt)
      if (decision.action !== 'release' || config.mode === 'preview') return decision
      try {
        await releaseKey(
          config,
          key,
          lookup.version,
          `Released automatically on WhatsApp request. Last activity ${decision.lastActivityAt}.`,
        )
        return { action: 'released', lastActivityAt: decision.lastActivityAt }
      } catch (error) {
        // The key changed after the lookup: decide again on its new state.
        const changed = ['KEY_STATE_CHANGED', 'KEY_NOT_ACTIVE'].includes(errorCode(error))
        if (!changed || attempt > 0) throw error
      }
    }
  } catch (error) {
    if (errorCode(error) === 'KEY_NOT_FOUND') {
      return { action: 'ask', reason: 'not_found', lastActivityAt: null }
    }
    console.error('[key-release] check failed:', errorCode(error))
    return { action: 'ask', reason: 'error', lastActivityAt: null }
  }
}

async function tryAlert(request: InboundKeyRequest, lines: string[]) {
  await alertStaff({
    accountId: request.accountId,
    conversationId: request.conversationId,
    title: '🔑 Key release needs a person',
    lines,
  }).catch((error) =>
    console.error('[key-release] staff alert failed:', error instanceof Error ? error.message : error),
  )
}

async function handle(
  config: KeyReleaseConfig,
  request: InboundKeyRequest,
  keys: string[],
): Promise<KeyRequestResult> {
  const db = supabaseAdmin()
  const outcomes: { key: string; outcome: Outcome }[] = []

  for (const key of keys) {
    // Record first: if this fails nothing has been released, and the unique
    // key on (message, key) stops a repeated delivery from acting twice.
    const { data: row, error } = await db
      .from('key_release_requests')
      .insert({
        account_id: request.accountId,
        conversation_id: request.conversationId,
        contact_id: request.contactId,
        message_id: request.messageId,
        activation_key: key,
        requested_at: request.receivedAt,
      })
      .select('id')
      .single()
    if (error || !row) throw new Error(`could not record the request: ${error?.message}`)

    const outcome = await resolveKey(config, key, request.receivedAt)
    const now = new Date().toISOString()
    const reason = outcome.action === 'ask' ? outcome.reason : outcome.action
    const status =
      config.mode === 'preview'
        ? 'preview'
        : outcome.action === 'released'
          ? 'released'
          : outcome.action === 'duplicate'
            ? 'duplicate'
            : 'pending'
    const { error: updateError } = await db
      .from('key_release_requests')
      .update({
        status,
        reason,
        last_activity_at: outcome.lastActivityAt,
        updated_at: now,
        ...(status === 'released' ? { decided_at: now } : {}),
      })
      .eq('id', row.id)
      .eq('account_id', request.accountId)
    // Keep going: the customer still has to hear about a released key.
    if (updateError) console.error('[key-release] could not save the outcome:', updateError.message)
    outcomes.push({ key, outcome })
  }

  if (config.mode === 'preview') return 'none'

  const released = outcomes.filter(({ outcome }) => outcome.action === 'released').map(({ key }) => key)
  const asks = outcomes.flatMap(({ key, outcome }) =>
    outcome.action === 'ask' ? [{ key, reason: outcome.reason }] : [],
  )
  if (asks.length) {
    await tryAlert(request, asks.map(({ key, reason }) => `${key}: ${ASK_REASON_TEXT[reason]}`))
  }
  if (released.length) {
    try {
      await engineSendText({
        accountId: request.accountId,
        userId: request.userId,
        conversationId: request.conversationId,
        contactId: request.contactId,
        text: releasedReply(released.length, asks.length ? released : []),
      })
    } catch (error) {
      console.error('[key-release] reply failed:', errorCode(error))
      await tryAlert(request, [`${released.join(', ')}: released, but the customer could not be told`])
      return 'needs_staff'
    }
  }
  if (asks.length) return 'needs_staff'
  await closeSettledChat(db, {
    accountId: request.accountId,
    conversationId: request.conversationId,
    seenUntil: request.receivedAt,
    because: 'key_released',
    keys,
  })
  return 'settled'
}

/**
 * Act on an inbound message that carries an activation key. Once it is
 * settled, the welcome menu and other automations stay quiet. Never throws.
 */
export async function handleInboundKeyRequest(request: InboundKeyRequest): Promise<KeyRequestResult> {
  try {
    const config = keyReleaseConfig(request.accountId)
    if (!config || MARKETING_COPY.test(request.text)) return 'none'
    const keys = [
      ...new Set([...extractLabeledActivationKeys(request.text), ...(request.unlabeledKeys ?? [])]),
    ]
    if (keys.length === 0) return 'none'
    return await handle(config, request, keys)
  } catch (error) {
    console.error('[key-release] failed:', errorCode(error))
    return 'none'
  }
}
