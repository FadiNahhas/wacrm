import { describe, expect, it } from 'vitest'
import type { Choice, Classification } from './classify'
import { decide, decideWithoutAi, openQuestion, staffPresent, type History, type HistoryRow } from './decide'

const NOW = new Date('2026-12-20T12:00:00Z')
const ago = (hours: number, minutes = 0) => new Date(NOW.getTime() - (hours * 60 + minutes) * 60_000)
const pick = (choice: Choice, over: Partial<Classification> = {}): Classification => ({
  choice,
  chapter: null,
  detailsGiven: false,
  ...over,
})
const row = (over: Partial<HistoryRow> = {}): HistoryRow => ({
  createdAt: ago(1),
  status: 'sent',
  choice: null,
  chapter: null,
  replyId: null,
  alertReason: null,
  awaiting: null,
  ...over,
})
const past = (rows: HistoryRow[] = [], over: Partial<History> = {}): History => ({
  staffRepliedAt: null,
  keyGiven: 'none',
  rows,
  ...over,
})
const run = (choice: Choice, history = past(), over: Partial<Classification> = {}) =>
  decide(pick(choice, over), history, NOW)

const HANDED_OVER = row({ choice: 'other', replyId: 'handover', alertReason: 'unsure' })
const TEST_REQUEST = row({ choice: 'teacher_test', replyId: 'teacher_test', alertReason: 'teacher_test' })
const COMPLAINT = row({ choice: 'complaint', replyId: 'handover', alertReason: 'complaint', createdAt: ago(23) })
const QUIET = { kind: 'silent', alertReason: null }
const handover = (alertReason: string) => ({ kind: 'reply', replyId: 'handover', alertReason, awaiting: null })

describe('staffPresent', () => {
  it.each([
    ['wrote 1 h 59 m ago', past([], { staffRepliedAt: ago(1, 59) }), true],
    ['wrote 2 h 1 m ago', past([], { staffRepliedAt: ago(2, 1) }), false],
    ['never wrote', past(), false],
    ['owe an answer to a complaint', past([COMPLAINT]), true],
    ['owe an answer to someone who asked for a person', past([{ ...COMPLAINT, choice: 'wants_person' }]), true],
    ['answered the complaint 3 h ago', past([COMPLAINT], { staffRepliedAt: ago(3) }), false],
    ['owe an answer to an ordinary hand-over', past([HANDED_OVER]), false],
  ])('staff %s', (_name, history, expected) => {
    expect(staffPresent(history, NOW)).toBe(expected)
  })
})

describe('openQuestion', () => {
  const asked = row({ choice: 'printed_copy', replyId: 'printed_copy', awaiting: 'printed_copy' })
  it('is the one the last reply asked', () => {
    expect(openQuestion(past([asked]), NOW)).toBe('printed_copy')
    expect(openQuestion(past([row({ replyId: 'book_pages' }), asked]), NOW)).toBeNull()
  })
  it('survives a message that got no reply', () => {
    expect(openQuestion(past([row({ status: 'silent', choice: 'thanks' }), asked]), NOW)).toBe('printed_copy')
  })
  it('ends when staff reply or after a day', () => {
    expect(openQuestion(past([asked], { staffRepliedAt: ago(0, 30) }), NOW)).toBeNull()
    expect(openQuestion(past([{ ...asked, createdAt: ago(24, 1) }]), NOW)).toBeNull()
  })
})

describe('decide: first question', () => {
  it.each([
    ['summaries', 'summaries', null, null],
    ['exam_topic', 'summaries', null, null],
    ['teacher_test', 'teacher_test', 'teacher_test', null],
    ['grade6_biography', 'grade6_biography', null, null],
    ['teacher_guide', 'teacher_guide', null, null],
    ['printed_copy', 'printed_copy', null, 'printed_copy'],
    ['digital_school_copy', 'digital_school_copy', null, 'digital_school_copy'],
    ['pdf', 'pdf_refusal', null, null],
    ['worksheet', 'worksheet_ask', null, 'worksheet'],
    ['offline', 'offline', null, 'offline'],
    ['install_ios', 'install_ios', null, null],
    ['install_android', 'install_android', null, null],
    ['install_computer', 'install_computer', null, null],
    ['install_unknown', 'install_ask', null, 'device'],
    ['book_pages', 'book_pages', null, null],
    ['no_book', 'no_book', null, null],
    ['activation', 'activation_ask', null, 'activation'],
    ['greeting', 'greeting', null, null],
    ['complaint', 'handover', 'complaint', null],
    ['wants_person', 'handover', 'wants_person', null],
    ['other', 'handover', 'unsure', null],
    ['answers_question', 'handover', 'unsure', null],
  ] as const)('%s -> %s', (choice, replyId, alertReason, awaiting) => {
    expect(run(choice)).toEqual({ kind: 'reply', replyId, alertReason, awaiting })
  })

  it('names the chapter when there is one', () => {
    expect(run('exam_topic', past(), { chapter: 'g8-french-revolution' })).toEqual({
      kind: 'reply',
      replyId: 'exam_topic',
      chapter: 'g8-french-revolution',
      alertReason: null,
      awaiting: null,
    })
  })

  it('goes straight to staff when the details are already there', () => {
    const details = { detailsGiven: true }
    expect(run('printed_copy', past(), details)).toMatchObject({ replyId: 'printed_copy', alertReason: 'copy_request', awaiting: null })
    expect(run('digital_school_copy', past(), details)).toMatchObject({ alertReason: 'copy_request', awaiting: null })
    expect(run('worksheet', past(), details)).toMatchObject({ replyId: 'worksheet_handover', alertReason: 'worksheet', awaiting: null })
  })

  it.each(['thanks', 'solved'] as const)('sends nothing for %s', (choice) => {
    expect(run(choice)).toEqual(QUIET)
  })
})

describe('decide: answers to our question', () => {
  const asked = (awaiting: HistoryRow['awaiting']) => past([row({ replyId: 'offline', awaiting })])
  it('passes a worksheet request on with its own reply', () => {
    expect(run('answers_question', asked('worksheet'))).toMatchObject({ replyId: 'worksheet_handover', alertReason: 'worksheet' })
  })
  it.each(['activation', 'printed_copy', 'digital_school_copy', 'offline', 'device'] as const)('hands over after %s', (awaiting) => {
    expect(run('answers_question', asked(awaiting))).toEqual(handover('answered_question'))
  })
  it('tells staff but not the customer when the hand-over message still stands', () => {
    const history = past([row({ replyId: 'offline', awaiting: 'offline' }), { ...HANDED_OVER, createdAt: ago(2) }])
    expect(run('answers_question', history)).toEqual({ kind: 'silent', alertReason: 'answered_question' })
  })
})

describe('decide: repeats and limits', () => {
  const sent = (replyId: HistoryRow['replyId'], over: Partial<HistoryRow> = {}) => row({ replyId, ...over })
  it('hands over instead of repeating a reply', () => {
    expect(run('book_pages', past([sent('book_pages')]))).toEqual(handover('repeat'))
  })
  it('may repeat a reply after a day, or one that never went out', () => {
    expect(run('book_pages', past([sent('book_pages', { createdAt: ago(24, 1) })]))).toMatchObject({ replyId: 'book_pages' })
    expect(run('book_pages', past([sent('book_pages', { status: 'failed' })]))).toMatchObject({ replyId: 'book_pages' })
  })
  it('treats two chapters as two different replies', () => {
    const history = past([sent('exam_topic', { chapter: 'g7-crusades' })])
    expect(run('exam_topic', history, { chapter: 'g8-french-revolution' })).toMatchObject({ replyId: 'exam_topic' })
    expect(run('exam_topic', history, { chapter: 'g7-crusades' })).toEqual(handover('repeat'))
  })
  it('refuses a PDF up to three times and then stays quiet', () => {
    const refusals = (n: number) => past(Array.from({ length: n }, () => sent('pdf_refusal', { choice: 'pdf' })))
    expect(run('pdf', refusals(2))).toMatchObject({ replyId: 'pdf_refusal', alertReason: null })
    expect(run('pdf', refusals(3))).toEqual(QUIET)
  })
  it('hands over after four replies, not counting PDF refusals', () => {
    const four = [sent('summaries'), sent('book_pages'), sent('install_ios'), sent('offline')]
    expect(run('teacher_guide', past(four))).toEqual(handover('limit'))
    expect(run('pdf', past(four))).toMatchObject({ replyId: 'pdf_refusal' })
    expect(run('teacher_guide', past([sent('pdf_refusal'), sent('pdf_refusal'), ...four.slice(2)]))).toMatchObject({ replyId: 'teacher_guide' })
  })
})

describe('decide: while staff have a request', () => {
  it('answers a clearly different question', () => {
    expect(run('book_pages', past([TEST_REQUEST]))).toMatchObject({ replyId: 'book_pages' })
    expect(run('pdf', past([HANDED_OVER]))).toMatchObject({ replyId: 'pdf_refusal' })
  })
  it.each(['teacher_test', 'other', 'greeting', 'thanks'] as const)('stays quiet for %s', (choice) => {
    expect(run(choice, past([TEST_REQUEST]))).toEqual(QUIET)
  })
  it('stays quiet rather than repeating a reply', () => {
    expect(run('book_pages', past([row({ replyId: 'book_pages' }), HANDED_OVER]))).toEqual(QUIET)
  })
  it('always confirms when someone asks for a person', () => {
    const repeated = row({ choice: 'summaries', replyId: 'handover', alertReason: 'repeat' })
    for (const earlier of [HANDED_OVER, TEST_REQUEST, repeated]) {
      expect(run('wants_person', past([earlier]))).toEqual(handover('wants_person'))
    }
  })
  it('tells staff about a complaint without a second message', () => {
    expect(run('complaint', past([HANDED_OVER]))).toEqual({ kind: 'silent', alertReason: 'complaint' })
  })
  it('counts a worksheet request passed to staff as told', () => {
    const worksheet = row({ choice: 'worksheet', replyId: 'worksheet_handover', alertReason: 'worksheet' })
    expect(run('complaint', past([worksheet]))).toEqual({ kind: 'silent', alertReason: 'complaint' })
  })
  it('tells staff when it works now, and that ends the wait', () => {
    expect(run('solved', past([HANDED_OVER]))).toEqual({ kind: 'silent', alertReason: 'solved' })
    const solved = row({ status: 'silent', choice: 'solved', alertReason: 'solved', createdAt: ago(0, 30) })
    expect(run('other', past([solved, HANDED_OVER]))).toEqual(handover('unsure'))
  })
  it.each([
    ['a day passed', past([{ ...HANDED_OVER, createdAt: ago(24, 1) }])],
    ['staff replied', past([{ ...HANDED_OVER, createdAt: ago(4) }], { staffRepliedAt: ago(3) })],
  ])('starts again once %s', (_name, history) => {
    expect(run('other', history)).toEqual(handover('unsure'))
  })
})

describe('decide: activation problems', () => {
  it('never asks for a key the customer already sent', () => {
    expect(run('activation', past([], { keyGiven: 'unlabeled' }))).toEqual({ kind: 'release' })
    expect(run('activation', past([], { keyGiven: 'handled' }))).toEqual(handover('still_stuck'))
  })
  it.each(['activation', 'answers_question', 'greeting'] as const)(
    'checks a key sent after we asked for it, even when read as %s',
    (choice) => {
      const asked = row({ choice: 'activation', replyId: 'activation_ask', awaiting: 'activation' })
      expect(run(choice, past([asked], { keyGiven: 'unlabeled' }))).toEqual({ kind: 'release' })
    },
  )
  it('asks what is needed when there is only a key', () => {
    expect(run('greeting', past([], { keyGiven: 'unlabeled' }))).toMatchObject({ replyId: 'greeting' })
  })
  it('stays quiet when staff already have the key', () => {
    const waiting = row({ choice: 'activation', replyId: 'handover', alertReason: 'key_release' })
    expect(run('activation', past([waiting], { keyGiven: 'handled' }))).toEqual(QUIET)
  })
})

describe('decide: a key dealt with while this message was on its way', () => {
  const history = past([], { keyGiven: 'in_hand' })
  it.each(['activation', 'greeting'] as const)('adds nothing to the release bot’s answer for %s', (choice) => {
    expect(run(choice, history)).toEqual(QUIET)
  })
  it('counts as the answer to our question about the key', () => {
    const asked = row({ choice: 'activation', replyId: 'activation_ask', awaiting: 'activation' })
    expect(run('answers_question', { ...history, rows: [asked] })).toEqual(QUIET)
  })
  it('still answers another question, and an upset customer', () => {
    expect(run('summaries', history)).toMatchObject({ replyId: 'summaries' })
    expect(run('complaint', history)).toEqual(handover('complaint'))
  })
})

describe('decideWithoutAi', () => {
  it('tells the customer when the release bot had to ask staff', () => {
    expect(decideWithoutAi('key_needs_staff', past(), NOW)).toEqual(handover('key_release'))
    expect(decideWithoutAi('key_needs_staff', past([], { staffRepliedAt: ago(1) }), NOW)).toEqual({ kind: 'silent', alertReason: 'key_release' })
    expect(decideWithoutAi('key_needs_staff', past([HANDED_OVER]), NOW)).toEqual({ kind: 'silent', alertReason: 'key_release' })
  })
  it('hands over a photo only when we had asked for the key', () => {
    const asked = past([row({ replyId: 'activation_ask', awaiting: 'activation' })])
    expect(decideWithoutAi('media', asked, NOW)).toEqual(handover('key_photo'))
    expect(decideWithoutAi('media', past([row({ replyId: 'offline', awaiting: 'offline' })]), NOW)).toBeNull()
    expect(decideWithoutAi('media', past(), NOW)).toBeNull()
  })
  it('invites the question after «another question», once', () => {
    expect(decideWithoutAi('question_tap', past(), NOW)).toMatchObject({ replyId: 'ask_question', alertReason: null })
    expect(decideWithoutAi('question_tap', past([row({ replyId: 'ask_question' })]), NOW)).toEqual(handover('repeat'))
  })
})
