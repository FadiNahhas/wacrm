import { supabaseAdmin } from '@/lib/automations/admin-client'
import { extractLabeledActivationKeys } from '@/lib/automations/activation-key'
import { engineSendText } from '@/lib/automations/meta-send'
import { resolveWebhookUrl } from '@/lib/automations/webhook-url'
import { pinnedFetch } from '@/lib/webhooks/pinned-fetch'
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

async function alertStaff(request: InboundKeyRequest, lines: string[]) {
  const site = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, '')
  const content = [
    '🔑 Key release needs a person',
    ...lines,
    ...(site ? [`Conversation: ${site}/inbox?c=${request.conversationId}`] : []),
  ].join('\n')
  const response = await pinnedFetch(resolveWebhookUrl('secret:support_discord', request.accountId), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`alert returned ${response.status}`)
}

async function tryAlert(request: InboundKeyRequest, lines: string[]) {
  await alertStaff(request, lines).catch((error) =>
    console.error('[key-release] staff alert failed:', error instanceof Error ? error.message : error),
  )
}

async function handle(config: KeyReleaseConfig, request: InboundKeyRequest, keys: string[]) {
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

  if (config.mode === 'preview') return false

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
      return false
    }
  }
  return asks.length === 0
}

/**
 * Act on an inbound message that carries a labelled activation key. Returns
 * true when the bot fully dealt with it, so the welcome menu and other
 * automations stay quiet. Never throws.
 */
export async function handleInboundKeyRequest(request: InboundKeyRequest): Promise<boolean> {
  try {
    const config = keyReleaseConfig(request.accountId)
    if (!config || MARKETING_COPY.test(request.text)) return false
    const keys = extractLabeledActivationKeys(request.text)
    if (keys.length === 0) return false
    return await handle(config, request, keys)
  } catch (error) {
    console.error('[key-release] failed:', errorCode(error))
    return false
  }
}
