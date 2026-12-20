import type { ChapterId } from './chapters'
import type { Awaiting, Choice, Classification } from './classify'
import type { ReplyId } from './replies'

/** Why staff are asked, in the words of the (English) support channel. */
export const ALERT_TEXT = {
  teacher_test: 'a teacher asks for a separate test',
  copy_request: 'a request for printed copies or a school copy',
  worksheet: 'a request for an activity as a worksheet',
  answered_question: 'the customer answered the bot’s question',
  complaint: 'a complaint or an upset customer',
  wants_person: 'the customer asks for a person',
  repeat: 'the approved reply did not help',
  limit: 'the bot has replied enough times today',
  still_stuck: 'still an activation problem after the key was checked',
  key_photo: 'the customer sent a photo or file after being asked for the key',
  key_release: 'the key request needs a decision',
  solved: 'the customer says it works now, so do not release the key',
  unsure: 'the bot has no approved reply for this',
} as const
export type AlertReason = keyof typeof ALERT_TEXT

/** One message the bot dealt with. */
export interface HistoryRow {
  createdAt: Date
  status: string
  choice: Choice | null
  chapter: ChapterId | null
  replyId: ReplyId | null
  alertReason: AlertReason | null
  awaiting: Awaiting | null
}

export interface History {
  staffRepliedAt: Date | null
  /**
   * Whether the customer sent a key in the last day:
   *   none       no
   *   unlabeled  one the release bot has not seen, because it had no label
   *   in_hand    the release bot answers for this message too: it dealt with
   *              the key after the message was sent, or is about to
   *   handled    one that was already checked before this message
   */
  keyGiven: 'none' | 'unlabeled' | 'in_hand' | 'handled'
  /** Newest first. */
  rows: HistoryRow[]
}

export type Action =
  | {
      kind: 'reply'
      replyId: ReplyId
      chapter?: ChapterId
      alertReason: AlertReason | null
      awaiting: Awaiting | null
    }
  /** Let the key-release bot check the unlabelled key. */
  | { kind: 'release' }
  | { kind: 'silent'; alertReason: AlertReason | null }

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const STAFF_PRESENT_MS = 2 * HOUR_MS
const MAX_REPLIES = 4
const MAX_PDF_REFUSALS = 3
const UNCOUNTED: ReplyId[] = ['pdf_refusal', 'handover']

const REPLY: Partial<Record<Choice, { replyId: ReplyId; awaiting?: Awaiting; alertReason?: AlertReason }>> = {
  summaries: { replyId: 'summaries' },
  exam_topic: { replyId: 'summaries' },
  teacher_test: { replyId: 'teacher_test', alertReason: 'teacher_test' },
  grade6_biography: { replyId: 'grade6_biography' },
  teacher_guide: { replyId: 'teacher_guide' },
  printed_copy: { replyId: 'printed_copy', awaiting: 'printed_copy' },
  digital_school_copy: { replyId: 'digital_school_copy', awaiting: 'digital_school_copy' },
  worksheet: { replyId: 'worksheet_ask', awaiting: 'worksheet' },
  offline: { replyId: 'offline', awaiting: 'offline' },
  install_ios: { replyId: 'install_ios' },
  install_android: { replyId: 'install_android' },
  install_computer: { replyId: 'install_computer' },
  install_unknown: { replyId: 'install_ask', awaiting: 'device' },
  book_pages: { replyId: 'book_pages' },
  no_book: { replyId: 'no_book' },
  activation: { replyId: 'activation_ask', awaiting: 'activation' },
  greeting: { replyId: 'greeting' },
}

const SILENT: Action = { kind: 'silent', alertReason: null }

const recent = (history: History, now: Date) =>
  history.rows.filter((row) => now.getTime() - row.createdAt.getTime() < DAY_MS)

/** Rows since staff last wrote. */
const unanswered = (history: History, now: Date) =>
  recent(history, now).filter((row) => !history.staffRepliedAt || row.createdAt > history.staffRepliedAt)

/** Requests staff still have to deal with. "It works now" closes them. */
function waitingRows(history: History, now: Date): HistoryRow[] {
  const rows = unanswered(history, now)
  const solved = rows.findIndex((row) => row.choice === 'solved')
  return (solved === -1 ? rows : rows.slice(0, solved)).filter((row) => row.alertReason !== null)
}

/** Staff are in the conversation, so nothing automatic should be sent. */
export function staffPresent(history: History, now: Date): boolean {
  const { staffRepliedAt } = history
  if (staffRepliedAt && now.getTime() - staffRepliedAt.getTime() < STAFF_PRESENT_MS) return true
  return unanswered(history, now).some(
    (row) => row.alertReason !== null && (row.choice === 'complaint' || row.choice === 'wants_person'),
  )
}

/** The question our last reply asked, while its answer is still expected. */
export function openQuestion(history: History, now: Date): Awaiting | null {
  return unanswered(history, now).find((row) => row.status === 'sent')?.awaiting ?? null
}

/** Replies that say the request went to staff. */
const PASSED_ON: (ReplyId | null)[] = ['handover', 'worksheet_handover']

/** Pass the conversation to staff, telling the customer once. */
function handOver(alertReason: AlertReason, history: History, now: Date): Action {
  if (waitingRows(history, now).some((row) => PASSED_ON.includes(row.replyId) && row.status === 'sent')) {
    return { kind: 'silent', alertReason }
  }
  return { kind: 'reply', replyId: 'handover', alertReason, awaiting: null }
}

/** Send an approved reply, unless it was sent before or the limit is reached. */
function answer(
  reply: { replyId: ReplyId; chapter?: ChapterId; awaiting?: Awaiting; alertReason?: AlertReason },
  history: History,
  now: Date,
): Action {
  const sent = recent(history, now).filter((row) => row.status === 'sent')
  const waiting = waitingRows(history, now).length > 0
  const repeated = sent.some(
    (row) => row.replyId === reply.replyId && (row.chapter ?? undefined) === reply.chapter,
  )
  const full =
    sent.filter((row) => row.replyId && !UNCOUNTED.includes(row.replyId)).length >= MAX_REPLIES
  if (repeated || full) return waiting ? SILENT : handOver(repeated ? 'repeat' : 'limit', history, now)
  return {
    kind: 'reply',
    replyId: reply.replyId,
    ...(reply.chapter ? { chapter: reply.chapter } : {}),
    alertReason: reply.alertReason ?? null,
    awaiting: reply.awaiting ?? null,
  }
}

/** What to do with a message the AI understood as `c`. Staff are not present. */
export function decide(c: Classification, history: History, now: Date): Action {
  const waiting = waitingRows(history, now)
  const { choice } = c

  if (choice === 'thanks') return SILENT
  if (choice === 'solved') return { kind: 'silent', alertReason: waiting.length ? 'solved' : null }
  // Silence would feel like being ignored, even if staff were already told.
  if (choice === 'wants_person') {
    return { kind: 'reply', replyId: 'handover', alertReason: choice, awaiting: null }
  }
  if (choice === 'complaint') return handOver(choice, history, now)
  if (choice === 'pdf') {
    const refusals = recent(history, now).filter(
      (row) => row.status === 'sent' && row.replyId === 'pdf_refusal',
    ).length
    return refusals >= MAX_PDF_REFUSALS
      ? SILENT
      : { kind: 'reply', replyId: 'pdf_refusal', alertReason: null, awaiting: null }
  }

  const question = openQuestion(history, now)
  if (history.keyGiven === 'unlabeled') {
    const sendsKey =
      question === 'activation' && (choice === 'answers_question' || choice === 'greeting')
    if (choice === 'activation' || sendsKey) return { kind: 'release' }
  }
  if (history.keyGiven === 'in_hand') {
    const aboutTheKey = question === 'activation' && choice === 'answers_question'
    if (choice === 'activation' || choice === 'greeting' || aboutTheKey) return SILENT
  }
  if (choice === 'answers_question' && question) {
    return question === 'worksheet'
      ? answer({ replyId: 'worksheet_handover', alertReason: 'worksheet' }, history, now)
      : handOver('answered_question', history, now)
  }

  const listed = REPLY[choice]
  const known = listed && choice !== 'greeting' && !waiting.some((row) => row.choice === choice)
  if (waiting.length && !known) return SILENT
  if (!listed) return handOver('unsure', history, now)
  if (choice === 'activation' && history.keyGiven === 'handled') {
    return waiting.length ? SILENT : handOver('still_stuck', history, now)
  }
  if (choice === 'exam_topic' && c.chapter) {
    return answer({ replyId: 'exam_topic', chapter: c.chapter }, history, now)
  }
  if (c.detailsGiven && choice === 'worksheet') {
    return answer({ replyId: 'worksheet_handover', alertReason: 'worksheet' }, history, now)
  }
  if (c.detailsGiven && (choice === 'printed_copy' || choice === 'digital_school_copy')) {
    return answer({ replyId: listed.replyId, alertReason: 'copy_request' }, history, now)
  }
  return answer(listed, history, now)
}

/** Cases that need no AI. Null leaves the message to the automations. */
export function decideWithoutAi(
  kind: 'key_needs_staff' | 'media' | 'question_tap',
  history: History,
  now: Date,
): Action | null {
  if (kind === 'question_tap') return answer({ replyId: 'ask_question' }, history, now)
  if (kind === 'media') {
    return openQuestion(history, now) === 'activation' ? handOver('key_photo', history, now) : null
  }
  return staffPresent(history, now)
    ? { kind: 'silent', alertReason: 'key_release' }
    : handOver('key_release', history, now)
}
