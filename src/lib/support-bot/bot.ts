import { supabaseAdmin } from '@/lib/automations/admin-client'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { cancelReplySensitiveWaits } from '@/lib/automations/pending-wait'
import { closeSettledChat } from '@/lib/conversations/close'
import {
  handleInboundKeyRequest,
  hasLabeledKeyOrMarketingCopy,
  mentionsMarketingCopy,
  type KeyRequestResult,
} from '@/lib/key-release/bot'
import { alertStaff } from '@/lib/support/staff-alert'
import { classify, type Choice } from './classify'
import { supportBotMode, type SupportBotMode } from './config'
import {
  ALERT_TEXT,
  decide,
  decideWithoutAi,
  openQuestion,
  staffPresent,
  type Action,
  type History,
  type HistoryRow,
} from './decide'
import { buildReply } from './replies'
import { unlabeledKeys } from './scrub'
import { sendReply } from './send'

export interface SupportRequest {
  accountId: string
  /** Account member recorded as the author of the bot's reply. */
  userId: string
  conversationId: string
  contactId: string
  /** `messages.id` of the customer's message. */
  messageId: string
  text: string
  /** WhatsApp's message type: text, image, audio, interactive… */
  messageType: string
  interactiveReplyId: string | null
  receivedAt: string
  /** What the key-release bot did with this message. */
  keyResult: KeyRequestResult
}

export interface SupportResult {
  /** The automations must stay quiet. */
  handled: boolean
  /**
   * The message goes to the automations after all, and it answers for the
   * customer's first message too, so the welcome has not been sent yet.
   */
  welcomeOwed: boolean
}

const LEFT: SupportResult = { handled: false, welcomeOwed: false }
const DONE: SupportResult = { handled: true, welcomeOwed: false }

const DAY_MS = 24 * 60 * 60 * 1000
/** People split one question over several messages. */
const BURST_WAIT_MS = 5000
const BURST_MAX_AGE_MS = 2 * 60 * 1000
/** A little less than the wait, for the time saving a row takes. */
const BURST_OVERLAP_MS = 4000
const MAX_MESSAGES = 5
const MAX_KEYS = 5
/** A check that takes longer than this has failed. */
const KEY_CHECK_MAX_MS = 2 * 60 * 1000
const UNIQUE_VIOLATION = '23505'
const ACTIVATION_MENU_KEYWORD = 'تفعيل'
const TAPS = ['sup_activate', 'sup_summaries', 'sup_question']
/** Placeholders the webhook stores for shared contacts and unknown types. */
const NOT_TYPED = /^\[(?:Contact|Unsupported)/

interface MessageRow {
  id: string
  content_type: string
  content_text: string | null
  error_code: number | string | null
  created_at: string
}
interface KeyRequestRow {
  activation_key: string
  status: string
  created_at: string
  updated_at: string
}
interface BotRow {
  id: string
  message_id: string
  status: string
  choice: string | null
  chapter: string | null
  reply_id: string | null
  alert_reason: string | null
  awaiting: string | null
  created_at: string
}

const time = (value: string) => Date.parse(value)
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

function must<T>(what: string, result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(`${what}: ${result.error.message}`)
  return result.data
}

/** One message on its way through the bot. */
class Turn {
  private readonly db = supabaseAdmin()
  private row: { id: string; created_at: string } | null = null
  private botRows: BotRow[] = []
  private history: History = { staffRepliedAt: null, keyGiven: 'none', rows: [] }

  constructor(
    private readonly mode: SupportBotMode,
    private readonly request: SupportRequest,
  ) {}

  private get live() {
    return this.mode === 'live'
  }

  async run(): Promise<SupportResult> {
    const { request } = this
    const { interactiveReplyId: tap, keyResult, text } = request
    if (tap !== null) return TAPS.includes(tap) && this.live ? this.handleTap(tap) : LEFT
    if (keyResult === 'settled') return LEFT
    if (keyResult === 'none' && hasLabeledKeyOrMarketingCopy(text)) return LEFT
    if (await this.somethingWaitsForAnAnswer()) return LEFT

    if (keyResult === 'needs_staff') {
      await this.loadHistory()
      return this.finish(decideWithoutAi('key_needs_staff', this.history, new Date()), 'activation')
    }
    if (request.messageType !== 'text' || NOT_TYPED.test(text)) return this.handleMedia()
    if (!text.trim()) return LEFT
    return this.handleText()
  }

  /** Buttons of the bot's own greeting. They work even when staff are around. */
  private async handleTap(tap: string): Promise<SupportResult> {
    const { request } = this
    if (tap === 'sup_activate') {
      if (!(await this.claim())) return DONE
      await runAutomationsForTrigger({
        accountId: request.accountId,
        triggerType: 'keyword_match',
        contactId: request.contactId,
        context: {
          message_text: ACTIVATION_MENU_KEYWORD,
          conversation_id: request.conversationId,
        },
      })
      await this.save({ status: 'settled', choice: 'activation' })
      return DONE
    }
    await this.loadHistory()
    const now = new Date()
    return tap === 'sup_question'
      ? this.finish(decideWithoutAi('question_tap', this.history, now), null)
      : this.finish(
          decide({ choice: 'summaries', chapter: null, detailsGiven: false }, this.history, now),
          'summaries',
        )
  }

  private async handleMedia(): Promise<SupportResult> {
    await this.loadHistory()
    const now = new Date()
    if (staffPresent(this.history, now)) return this.finish({ kind: 'silent', alertReason: null }, null)
    return this.finish(decideWithoutAi('media', this.history, now), null)
  }

  private async handleText(): Promise<SupportResult> {
    const { request } = this
    if (!(await this.claim())) return DONE
    await new Promise((resolve) => setTimeout(resolve, BURST_WAIT_MS))

    await this.loadHistory()
    const messages = await this.customerMessages()
    if (this.newerMessageAnswers(messages)) {
      await this.save({ status: 'superseded' })
      return DONE
    }
    const now = new Date()
    const { earlier, current } = this.split(messages)
    const keys = await this.findKeys(messages)
    const understood = await classify(this.db, {
      accountId: request.accountId,
      conversationId: request.conversationId,
      earlier: earlier.map((message) => message.content_text ?? ''),
      current: current.map((message) => message.content_text ?? ''),
      awaiting: openQuestion(this.history, now),
    })
    // Staff have this chat: only notice that the customer is done.
    if (staffPresent(this.history, now) && understood?.choice !== 'thanks' && understood?.choice !== 'solved') {
      return this.finish({ kind: 'silent', alertReason: null }, null)
    }
    if (!understood) {
      await this.save({ status: 'fallback' })
      return { handled: false, welcomeOwed: await this.owesWelcome(current) }
    }

    const action = decide(understood, this.history, new Date())
    if (action.kind !== 'release') return this.finish(action, understood.choice, understood.chapter)
    const result = this.live
      ? await handleInboundKeyRequest({ ...request, unlabeledKeys: keys })
      : 'settled'
    if (result === 'settled') {
      await this.save({ status: 'settled', choice: 'activation' })
      await this.cancelFollowUp()
      return DONE
    }
    if (result === 'none') {
      await this.save({ status: 'fallback', choice: 'activation' })
      return { handled: false, welcomeOwed: await this.owesWelcome(current) }
    }
    return this.finish(decideWithoutAi('key_needs_staff', this.history, new Date()), 'activation')
  }

  /** Take this message. False when another run already has it. */
  private async claim(): Promise<boolean> {
    if (this.row) return true
    const { request } = this
    const { data, error } = await this.db
      .from('support_bot_replies')
      .insert({
        account_id: request.accountId,
        conversation_id: request.conversationId,
        contact_id: request.contactId,
        message_id: request.messageId,
        mode: this.mode,
      })
      .select('id, created_at')
      .single()
    if (error?.code === UNIQUE_VIOLATION) return false
    if (error || !data) throw new Error(`could not record the message: ${error?.message}`)
    this.row = data
    return true
  }

  private async save(patch: Record<string, unknown>): Promise<void> {
    const { error } = await this.db
      .from('support_bot_replies')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', this.row?.id)
      .eq('account_id', this.request.accountId)
    if (error) console.error('[support-bot] could not save the outcome:', error.message)
  }

  /** Carry out a decision. Null leaves the message to the automations. */
  private async finish(
    action: Action | null,
    choice: Choice | null,
    chapter: string | null = null,
  ): Promise<SupportResult> {
    if (!action || action.kind === 'release') return LEFT
    if (!(await this.claim())) return DONE
    const { request } = this
    const outcome = { choice, chapter, alert_reason: action.alertReason }

    if (action.kind === 'silent') {
      await this.save({ ...outcome, status: 'silent' })
      if (action.alertReason) await this.alert(action.alertReason)
      if (choice === 'solved') await this.cancelFollowUp()
      if (this.live && (choice === 'thanks' || choice === 'solved')) {
        await closeSettledChat(this.db, {
          accountId: request.accountId,
          conversationId: request.conversationId,
          seenUntil: request.receivedAt,
          because: choice,
        })
      }
      return DONE
    }

    const reply = buildReply(action.replyId, { chapter: action.chapter, now: new Date() })
    const sent =
      !this.live ||
      (await sendReply(
        {
          accountId: request.accountId,
          userId: request.userId,
          conversationId: request.conversationId,
          contactId: request.contactId,
        },
        reply,
      ))
    await this.save({
      ...outcome,
      chapter: action.chapter ?? null,
      status: sent ? 'sent' : 'failed',
      reply_id: action.replyId,
      awaiting: action.awaiting,
    })
    if (!sent) await this.alert('not_sent')
    else if (action.alertReason) await this.alert(action.alertReason)
    await this.cancelFollowUp()
    return DONE
  }

  private async alert(reason: keyof typeof ALERT_TEXT | 'not_sent'): Promise<void> {
    // The release bot has already told staff which key needs a decision.
    if (!this.live || reason === 'key_release') return
    const why = reason === 'not_sent' ? 'the reply could not be sent' : ALERT_TEXT[reason]
    try {
      await alertStaff({
        accountId: this.request.accountId,
        conversationId: this.request.conversationId,
        title: '💬 A customer needs a person',
        lines: [`Reason: ${why}`],
      })
    } catch (error) {
      console.error('[support-bot] staff alert failed:', errorText(error))
    }
  }

  /** The "do you still need help?" message makes no sense after an answer. */
  private async cancelFollowUp(): Promise<void> {
    if (!this.live) return
    try {
      await cancelReplySensitiveWaits(this.request.accountId, this.request.contactId)
    } catch (error) {
      console.error('[support-bot] could not cancel the follow-up:', errorText(error))
    }
  }

  private async somethingWaitsForAnAnswer(): Promise<boolean> {
    const { accountId, contactId } = this.request
    const [parked, flow] = await Promise.all([
      this.db
        .from('automation_pending_executions')
        .select('id')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .eq('status', 'awaiting_reply')
        .gt('run_at', new Date().toISOString())
        .limit(1),
      this.db
        .from('flow_runs')
        .select('id')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .eq('status', 'active')
        .limit(1),
    ])
    return Boolean(must('automations', parked)?.length || must('flows', flow)?.length)
  }

  private async loadHistory(): Promise<void> {
    const { conversationId } = this.request
    const since = new Date(Date.now() - DAY_MS).toISOString()
    const [bot, staff] = await Promise.all([
      this.db
        .from('support_bot_replies')
        .select('id, message_id, status, choice, chapter, reply_id, alert_reason, awaiting, created_at')
        .eq('conversation_id', conversationId)
        .eq('mode', this.mode)
        .gte('created_at', since)
        .order('created_at', { ascending: false }),
      this.db
        .from('messages')
        .select('created_at')
        .eq('conversation_id', conversationId)
        .eq('sender_type', 'agent')
        .neq('status', 'failed')
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(1),
    ])
    this.botRows = (must('bot history', bot) ?? []) as BotRow[]
    const staffAt = must('staff messages', staff)?.[0]?.created_at as string | undefined
    this.history = {
      staffRepliedAt: staffAt ? new Date(staffAt) : null,
      keyGiven: 'none',
      rows: this.botRows
        .filter((row) => ['sent', 'silent', 'failed', 'settled'].includes(row.status))
        .map((row) => ({
          createdAt: new Date(row.created_at),
          status: row.status,
          choice: row.choice as HistoryRow['choice'],
          chapter: row.chapter as HistoryRow['chapter'],
          replyId: row.reply_id as HistoryRow['replyId'],
          alertReason: row.alert_reason as HistoryRow['alertReason'],
          awaiting: row.awaiting as HistoryRow['awaiting'],
        })),
    }
  }

  /** What the customer typed or tapped in the last day, oldest first. */
  private async customerMessages(): Promise<MessageRow[]> {
    const result = await this.db
      .from('messages')
      .select('id, content_type, content_text, error_code, created_at')
      .eq('conversation_id', this.request.conversationId)
      .eq('sender_type', 'customer')
      .in('content_type', ['text', 'interactive'])
      .gte('created_at', new Date(Date.now() - DAY_MS).toISOString())
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(30)
    return ((must('customer messages', result) ?? []) as MessageRow[])
      .filter((m) => m.content_text?.trim() && !m.error_code && !NOT_TYPED.test(m.content_text))
      .reverse()
  }

  /** Messages this bot answers, as opposed to taps and labelled keys. */
  private isQuestion(message: MessageRow): boolean {
    return message.content_type === 'text' && !hasLabeledKeyOrMarketingCopy(message.content_text ?? '')
  }

  /**
   * Whether a later message of the same burst will answer for this one. It
   * reads the conversation a few seconds after its own start, so it sees this
   * message unless it started well before this one did.
   */
  private newerMessageAnswers(messages: MessageRow[]): boolean {
    const { messageId, receivedAt } = this.request
    const ownStart = time(this.row?.created_at ?? receivedAt)
    return messages.some((message) => {
      if (message.id === messageId || !this.isQuestion(message)) return false
      const later = time(message.created_at) - time(receivedAt)
      if (later < 0 || (later === 0 && message.id < messageId)) return false
      const row = this.botRows.find((candidate) => candidate.message_id === message.id)
      return !row || time(row.created_at) > ownStart - BURST_OVERLAP_MS
    })
  }

  private split(messages: MessageRow[]): { earlier: MessageRow[]; current: MessageRow[] } {
    const undecided = (message: MessageRow) => {
      const row = this.botRows.find((candidate) => candidate.message_id === message.id)
      return !row || row.status === 'working' || row.status === 'superseded'
    }
    const current = messages.filter(
      (message) =>
        message.id === this.request.messageId ||
        (this.isQuestion(message) &&
          undecided(message) &&
          Date.now() - time(message.created_at) < BURST_MAX_AGE_MS),
    )
    const earlier = messages.filter((message) => !current.includes(message))
    return { earlier: earlier.slice(-MAX_MESSAGES), current: current.slice(-MAX_MESSAGES) }
  }

  /** Note whether the customer sent a key, and return the unchecked ones. */
  private async findKeys(messages: MessageRow[]): Promise<string[]> {
    const { conversationId, receivedAt } = this.request
    const result = await this.db
      .from('key_release_requests')
      .select('activation_key, status, created_at, updated_at')
      .eq('conversation_id', conversationId)
      .gte('created_at', new Date(Date.now() - DAY_MS).toISOString())
    const requests = (must('key requests', result) ?? []) as KeyRequestRow[]
    const checked = new Set(requests.map((row) => row.activation_key))
    const typed = messages.filter((message) => message.content_type === 'text')
    const textOf = (message: MessageRow) => message.content_text ?? ''

    // Releasing cannot fix an expired marketing copy.
    const marketing = typed.some((message) => mentionsMarketingCopy(textOf(message)))
    const keys = marketing
      ? []
      : [...new Set(typed.flatMap((message) => unlabeledKeys(textOf(message))))]
          .filter((key) => !checked.has(key))
          .slice(0, MAX_KEYS)

    const labelled = typed.filter((message) => hasLabeledKeyOrMarketingCopy(textOf(message)))
    const inHand =
      labelled.some((message) => time(message.created_at) >= time(receivedAt)) ||
      requests.some(
        (row) =>
          time(row.updated_at) >= time(receivedAt) ||
          (row.status === 'checking' && Date.now() - time(row.created_at) < KEY_CHECK_MAX_MS),
      )
    this.history.keyGiven = keys.length
      ? 'unlabeled'
      : inHand
        ? 'in_hand'
        : checked.size || labelled.length
          ? 'handled'
          : 'none'
    return keys
  }

  /** An earlier message of this burst was the customer's very first one. */
  private async owesWelcome(current: MessageRow[]): Promise<boolean> {
    const others = current.filter((message) => message.id !== this.request.messageId)
    if (others.length === 0) return false
    const result = await this.db
      .from('conversations')
      .select('first_inbound_at')
      .eq('id', this.request.conversationId)
      .eq('account_id', this.request.accountId)
      .maybeSingle()
    const firstAt = must('conversation', result)?.first_inbound_at as string | null | undefined
    return Boolean(firstAt && others.some((message) => time(message.created_at) === time(firstAt)))
  }
}

async function run(mode: SupportBotMode, request: SupportRequest): Promise<SupportResult> {
  try {
    if (supportBotMode(request.accountId, request.contactId) !== mode) return LEFT
    return await new Turn(mode, request).run()
  } catch (error) {
    console.error('[support-bot] failed:', errorText(error))
    return LEFT
  }
}

/**
 * Answer a customer's message when the bot is live. Call it after the
 * key-release bot and before flows and automations. Never throws.
 */
export const handleSupportMessage = (request: SupportRequest) => run('live', request)

/**
 * Record what the bot would do, when it is in preview. Call it last: it
 * takes a few seconds and must not hold up what the customer gets today.
 */
export async function previewSupportMessage(request: SupportRequest): Promise<void> {
  await run('preview', request)
}
