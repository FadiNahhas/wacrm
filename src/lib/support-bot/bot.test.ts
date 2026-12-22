import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  failing: new Set<string>(),
  classify: vi.fn(),
  send: vi.fn(),
  alert: vi.fn(),
  release: vi.fn(),
  runAutomations: vi.fn(),
  cancelWaits: vi.fn(),
  close: vi.fn(),
}))

/** Just enough of the query builder to run the bot's real queries. */
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const filters: ((row: Row) => boolean)[] = []
      let max = Infinity
      const sort: { column: string; ascending: boolean }[] = []
      let write: ((rows: Row[]) => { data: unknown; error: unknown }) | null = null
      const run = () => {
        if (h.failing.has(table)) return { data: null, error: { message: `${table} down` } }
        const rows = (h.tables[table] ??= [])
        if (write) return write(rows.filter((row) => filters.every((f) => f(row))))
        const found = rows
          .filter((row) => filters.every((f) => f(row)))
          .sort((a, b) => {
            for (const { column, ascending } of sort) {
              const [x, y] = [String(a[column]), String(b[column])]
              if (x !== y) return (x < y ? -1 : 1) * (ascending ? 1 : -1)
            }
            return 0
          })
        return { data: found.slice(0, max).map((row) => ({ ...row })), error: null }
      }
      const single = async () => {
        const { data, error } = run()
        return { data: Array.isArray(data) ? (data[0] ?? null) : data, error }
      }
      const chain = {
        select: () => chain,
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), chain),
        neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), chain),
        in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), chain),
        gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), chain),
        gt: (c: string, v: string) => (filters.push((r) => String(r[c]) > v), chain),
        order: (column: string, o?: { ascending?: boolean }) => (sort.push({ column, ascending: o?.ascending ?? true }), chain),
        limit: (n: number) => ((max = n), chain),
        insert: (row: Row) => {
          write = () => {
            const rows = h.tables[table]
            if (table === 'support_bot_replies' && rows.some((r) => r.message_id === row.message_id)) {
              return { data: null, error: { code: '23505', message: 'duplicate' } }
            }
            const saved = { id: `row-${rows.length + 1}`, created_at: new Date().toISOString(), status: 'working', choice: null, chapter: null, reply_id: null, alert_reason: null, awaiting: null, ...row }
            rows.push(saved)
            return { data: { ...saved }, error: null }
          }
          return chain
        },
        update: (patch: Row) => {
          write = (hit) => (hit.forEach((r) => Object.assign(r, patch)), { data: null, error: null })
          return chain
        },
        single,
        maybeSingle: single,
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(run()).then(resolve),
      }
      return chain
    },
  }),
}))
vi.mock('./classify', () => ({ classify: h.classify }))
vi.mock('./send', () => ({ sendReply: h.send }))
vi.mock('@/lib/conversations/close', () => ({ closeSettledChat: h.close }))
vi.mock('@/lib/support/staff-alert', () => ({ alertStaff: h.alert }))
vi.mock('@/lib/key-release/bot', async (original) => ({
  ...(await original<typeof import('@/lib/key-release/bot')>()),
  handleInboundKeyRequest: h.release,
}))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: h.runAutomations }))
vi.mock('@/lib/automations/pending-wait', () => ({ cancelReplySensitiveWaits: h.cancelWaits }))

import { handleSupportMessage, previewSupportMessage, type SupportRequest } from './bot'

const START = Date.parse('2026-12-20T10:00:00Z')
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString()
const LEFT = { handled: false, welcomeOwed: false }
const DONE = { handled: true, welcomeOwed: false }

const message = (id: string, text: string | null, seconds = 0, over: Row = {}) => {
  const row = { id, conversation_id: 'conv-1', sender_type: 'customer', content_type: 'text', content_text: text, error_code: null, status: 'delivered', created_at: at(seconds), ...over }
  h.tables.messages.push(row)
  return row
}
const request = (id: string, text: string, over: Partial<SupportRequest> = {}): SupportRequest => ({
  accountId: 'acc-1',
  userId: 'user-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  messageId: id,
  text,
  messageType: 'text',
  interactiveReplyId: null,
  receivedAt: at(0),
  keyResult: 'none',
  ...over,
})
const pick = (choice: string, over: Row = {}) => ({ choice, chapter: null, detailsGiven: false, ...over })
const rows = () => h.tables.support_bot_replies
const pastRow = (over: Row) =>
  rows().push({ id: `old-${rows().length}`, conversation_id: 'conv-1', account_id: 'acc-1', message_id: `old-${rows().length}`, mode: 'live', status: 'sent', choice: null, chapter: null, reply_id: null, alert_reason: null, awaiting: null, created_at: at(-600), ...over })
/** Run to the end, letting the few seconds of waiting pass. */
async function finish<T>(work: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(30_000)
  return work
}
const ask = (text: string, over: Partial<SupportRequest> = {}) => {
  message('m1', text)
  return finish(handleSupportMessage(request('m1', text, over)))
}
const sentTexts = () => h.send.mock.calls.map((call) => call[1].text as string)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START + 1000)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubEnv('SUPPORT_BOT_MODE', 'live')
  vi.stubEnv('SUPPORT_BOT_ACCOUNT_ID', 'acc-1')
  h.failing.clear()
  h.tables = {
    messages: [],
    support_bot_replies: [],
    key_release_requests: [],
    automation_pending_executions: [],
    flow_runs: [],
    conversations: [{ id: 'conv-1', account_id: 'acc-1', first_inbound_at: at(-100_000) }],
  }
  h.classify.mockReset().mockResolvedValue(pick('book_pages'))
  h.send.mockReset().mockResolvedValue(true)
  h.alert.mockReset().mockResolvedValue(undefined)
  h.release.mockReset().mockResolvedValue('settled')
  h.runAutomations.mockReset().mockResolvedValue(undefined)
  h.close.mockReset().mockResolvedValue(true)
  h.cancelWaits.mockReset().mockResolvedValue(undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('answering a question', () => {
  it('sends the approved reply once and records it without the customer’s words', async () => {
    expect(await ask('وين صفحات الكتاب')).toEqual(DONE)
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0][0]).toEqual({ accountId: 'acc-1', userId: 'user-1', conversationId: 'conv-1', contactId: 'contact-1' })
    expect(h.send.mock.calls[0][1]).toMatchObject({ image: 'book' })
    expect(rows()).toMatchObject([{ message_id: 'm1', mode: 'live', status: 'sent', choice: 'book_pages', reply_id: 'book_pages' }])
    expect(JSON.stringify(rows())).not.toContain('وين')
    expect(h.alert).not.toHaveBeenCalled()
    expect(h.cancelWaits).toHaveBeenCalledWith('acc-1', 'contact-1')
  })

  it('asks staff with a reason, a conversation and none of the customer’s words', async () => {
    h.classify.mockResolvedValue(pick('complaint'))
    await ask('خدمة سيئة')
    expect(sentTexts()[0]).toContain('وصلت رسالتكم إلى فريق الدعم')
    const alert = h.alert.mock.calls[0][0]
    expect(alert).toMatchObject({ accountId: 'acc-1', conversationId: 'conv-1', lines: ['Reason: a complaint or an upset customer'] })
    expect(JSON.stringify(alert)).not.toContain('خدمة')
  })

  it('keeps the automations quiet even when it sends nothing', async () => {
    h.classify.mockResolvedValue(pick('thanks'))
    expect(await ask('شكرا')).toEqual(DONE)
    expect(h.send).not.toHaveBeenCalled()
    expect(h.cancelWaits).not.toHaveBeenCalled()
  })

  it('cancels the follow-up when the customer says it works', async () => {
    h.classify.mockResolvedValue(pick('solved'))
    await ask('زبط شكرا')
    expect(h.cancelWaits).toHaveBeenCalledTimes(1)
  })

  it('does nothing for a message that is already being handled', async () => {
    pastRow({ message_id: 'm1', status: 'working' })
    expect(await ask('سؤال')).toEqual(DONE)
    expect(h.classify).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
  })

  it('tells staff when the reply could not be sent', async () => {
    h.send.mockResolvedValue(false)
    expect(await ask('سؤال')).toEqual(DONE)
    expect(rows()[0]).toMatchObject({ status: 'failed' })
    expect(h.alert.mock.calls[0][0].lines).toEqual(['Reason: the reply could not be sent'])
  })

  it('still counts as answered when the staff alert fails', async () => {
    h.classify.mockResolvedValue(pick('other'))
    h.alert.mockRejectedValue(new Error('discord down'))
    expect(await ask('سؤال')).toEqual(DONE)
    expect(rows()[0]).toMatchObject({ status: 'sent', reply_id: 'handover' })
  })
})

describe('messages it leaves alone', () => {
  it.each([
    ['the bot is off', () => vi.stubEnv('SUPPORT_BOT_MODE', 'off'), {}],
    ['the bot is in preview', () => vi.stubEnv('SUPPORT_BOT_MODE', 'preview'), {}],
    ['the account is another tenant', () => vi.stubEnv('SUPPORT_BOT_ACCOUNT_ID', 'acc-2'), {}],
    ['it is a tap on another menu', () => {}, { interactiveReplyId: 'btnweb', messageType: 'interactive' }],
    ['the release bot settled it', () => {}, { keyResult: 'settled' as const }],
    ['an automation waits for the answer', () => h.tables.automation_pending_executions.push({ account_id: 'acc-1', contact_id: 'contact-1', status: 'awaiting_reply', run_at: at(3600) }), {}],
    ['a flow waits for the answer', () => h.tables.flow_runs.push({ account_id: 'acc-1', contact_id: 'contact-1', status: 'active' }), {}],
    ['it is an ordinary photo', () => {}, { messageType: 'image' }],
    ['the database is down', () => h.failing.add('messages'), {}],
  ])('when %s', async (_name, arrange, over) => {
    arrange()
    expect(await ask('سؤال', over)).toEqual(LEFT)
    expect(h.send).not.toHaveBeenCalled()
    expect(h.alert).not.toHaveBeenCalled()
  })

  it.each([
    ['an expired marketing copy', 'انتهت صلاحية النسخة التسويقية'],
    ['a labelled key the release bot did not take', 'مفتاح التفعيل: TEST01'],
  ])('such as %s', async (_name, text) => {
    expect(await ask(text)).toEqual(LEFT)
    expect(h.classify).not.toHaveBeenCalled()
  })

  it('does not wait for an automation whose deadline has passed', async () => {
    h.tables.automation_pending_executions.push({ account_id: 'acc-1', contact_id: 'contact-1', status: 'awaiting_reply', run_at: at(-5) })
    expect(await ask('سؤال')).toEqual(DONE)
  })
})

describe('when the AI cannot be used', () => {
  beforeEach(() => h.classify.mockResolvedValue(null))

  it('hands the message to the automations', async () => {
    expect(await ask('سؤال')).toEqual(LEFT)
    expect(rows()[0]).toMatchObject({ status: 'fallback' })
  })

  it('still owes the welcome when the first message of the burst gave way', async () => {
    h.tables.conversations[0].first_inbound_at = at(0)
    message('m1', 'مرحبا', 0)
    const first = handleSupportMessage(request('m1', 'مرحبا'))
    await vi.advanceTimersByTimeAsync(2000)
    message('m2', 'وين الملخص', 2)
    const second = handleSupportMessage(request('m2', 'وين الملخص', { receivedAt: at(2) }))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await first).toEqual(DONE)
    expect(await second).toEqual({ handled: false, welcomeOwed: true })
  })
})

describe('several messages sent quickly', () => {
  async function burst(secondAt: number, ids: [string, string]) {
    message(ids[0], 'مرحبا', 0)
    const first = handleSupportMessage(request(ids[0], 'مرحبا'))
    await vi.advanceTimersByTimeAsync(700)
    message(ids[1], 'وين صفحات الكتاب', secondAt)
    const second = handleSupportMessage(request(ids[1], 'وين صفحات الكتاب', { receivedAt: at(secondAt) }))
    await vi.advanceTimersByTimeAsync(30_000)
    await Promise.all([first, second])
  }

  it.each([
    ['a few seconds apart', 3, ['a', 'b']],
    ['in the same second', 0, ['a', 'b']],
    ['in the same second, ids the other way round', 0, ['b', 'a']],
  ] as [string, number, [string, string]][])('are answered once, together: %s', async (_name, secondAt, ids) => {
    await burst(secondAt, ids)
    expect(h.classify).toHaveBeenCalledTimes(1)
    expect([...h.classify.mock.calls[0][1].current].sort()).toEqual(['مرحبا', 'وين صفحات الكتاب'].sort())
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(rows().map((row) => row.status).sort()).toEqual(['sent', 'superseded'])
  })

  it('does not give way to a photo or to a key the release bot takes', async () => {
    message('m1', 'وين صفحات الكتاب', 0)
    const first = handleSupportMessage(request('m1', 'وين صفحات الكتاب'))
    message('m2', null, 1, { content_type: 'image' })
    message('m3', 'مفتاح التفعيل: TEST01', 2)
    await finish(first)
    expect(h.send).toHaveBeenCalledTimes(1)
  })

  it('does not drop a message that arrives late with an older time', async () => {
    message('m2', 'سؤال اول', 5)
    await finish(handleSupportMessage(request('m2', 'سؤال اول', { receivedAt: at(5) })))
    h.classify.mockResolvedValue(pick('offline'))
    message('m1', 'بدون انترنت', 4)
    await finish(handleSupportMessage(request('m1', 'بدون انترنت', { receivedAt: at(4) })))
    expect(h.send).toHaveBeenCalledTimes(2)
  })
})

describe('what the AI is shown', () => {
  it('separates the new message from the last day’s messages and button taps', async () => {
    message('x', 'رسالة من زمان', -90_000)
    message('t', 'جرّبت ولم أنجح', -300, { content_type: 'interactive' })
    message('c', '[Contact] Omar 0521234567', -200)
    message('e', '[Unsupported message (unsupported)]', -190, { error_code: 131051 })
    message('b', 'رد البوت', -100, { sender_type: 'bot' })
    message('p', 'لا يفتح', -60)
    pastRow({ message_id: 'p', status: 'sent', reply_id: 'offline', awaiting: 'offline', created_at: at(-60) })
    await ask('مش زابط')
    expect(h.classify.mock.calls[0][1]).toMatchObject({
      earlier: ['جرّبت ولم أنجح', 'لا يفتح'],
      current: ['مش زابط'],
      awaiting: 'offline',
    })
  })
})

describe('staff in the conversation', () => {
  it('sends nothing at all, not even the automations', async () => {
    message('s', 'رد الموظف', -600, { sender_type: 'agent', status: 'read' })
    expect(await ask('سؤال')).toEqual(DONE)
    expect(h.alert).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
    expect(rows()[0]).toMatchObject({ status: 'silent' })
  })
  it('includes photos', async () => {
    message('s', 'رد الموظف', -600, { sender_type: 'agent', status: 'read' })
    expect(await ask('', { messageType: 'image' })).toEqual(DONE)
  })
  it('does not count a staff message that failed to send', async () => {
    message('s', 'رد الموظف', -600, { sender_type: 'agent', status: 'failed' })
    await ask('سؤال')
    expect(h.send).toHaveBeenCalledTimes(1)
  })
})

describe('keys', () => {
  const NEEDS_STAFF = { keyResult: 'needs_staff' as const }

  it('tells the customer when the release bot had to ask staff, without a second alert', async () => {
    expect(await ask('مفتاح التفعيل: TEST01', NEEDS_STAFF)).toEqual(DONE)
    expect(sentTexts()[0]).toContain('وصلت رسالتكم إلى فريق الدعم')
    expect(h.alert).not.toHaveBeenCalled()
    expect(rows()[0]).toMatchObject({ choice: 'activation', alert_reason: 'key_release' })
  })

  it('sends a key without a label to the release bot when the customer is stuck', async () => {
    h.classify.mockResolvedValue(pick('activation'))
    expect(await ask('TEST01 مفعل على جهاز تاني')).toEqual(DONE)
    expect(h.release.mock.calls[0][0]).toMatchObject({ messageId: 'm1', unlabeledKeys: ['TEST01'] })
    expect(h.send).not.toHaveBeenCalled()
    expect(rows()[0]).toMatchObject({ status: 'settled' })
  })

  it('uses a key sent an hour earlier instead of asking for it', async () => {
    message('k', 'TEST01', -3600)
    h.classify.mockResolvedValue(pick('activation'))
    await ask('لسا مش عم يفتح')
    expect(h.release.mock.calls[0][0]).toMatchObject({ unlabeledKeys: ['TEST01'] })
    expect(h.send).not.toHaveBeenCalled()
  })

  it('never checks the same key twice, and never asks for it again', async () => {
    message('k', 'TEST01', -3600)
    h.tables.key_release_requests.push({ conversation_id: 'conv-1', activation_key: 'TEST01', created_at: at(-3600) })
    h.classify.mockResolvedValue(pick('activation'))
    await ask('لسا مش عم يفتح')
    expect(h.release).not.toHaveBeenCalled()
    expect(sentTexts()[0]).toContain('وصلت رسالتكم إلى فريق الدعم')
  })

  it('finds a key behind many later messages', async () => {
    message('k', 'TES-T01', -3600)
    for (let i = 0; i < 8; i++) {
      message(`p${i}`, 'رسالة', -3000 + i)
      pastRow({ message_id: `p${i}`, status: 'silent' })
    }
    h.classify.mockResolvedValue(pick('activation'))
    await ask('لسا مش عم يفتح')
    expect(h.release.mock.calls[0][0]).toMatchObject({ unlabeledKeys: ['TEST01'] })
  })

  it('never releases the key of an expired marketing copy', async () => {
    message('k', 'TEST01', -600)
    message('c', 'انتهت صلاحية النسخة التسويقية', -300)
    h.classify.mockResolvedValue(pick('activation'))
    await ask('مش عم يفتح')
    expect(h.release).not.toHaveBeenCalled()
    expect(rows()[0]).toMatchObject({ reply_id: 'handover' })
  })

  describe('while the release bot answers', () => {
    const request = (over: Row) =>
      h.tables.key_release_requests.push({ conversation_id: 'conv-1', activation_key: 'TEST01', status: 'released', created_at: at(-20), updated_at: at(2), ...over })
    beforeEach(() => h.classify.mockResolvedValue(pick('activation')))

    it.each([
      ['released after this message was sent', () => request({})],
      ['still being checked', () => request({ status: 'checking', updated_at: at(-20) })],
      ['sent right after this message', () => message('k', 'مفتاح التفعيل: TEST01', 2)],
    ])('says nothing more about a key %s', async (_name, arrange) => {
      arrange()
      expect(await ask('الكتاب مش عم يفتح')).toEqual(DONE)
      expect(h.send).not.toHaveBeenCalled()
      expect(h.alert).not.toHaveBeenCalled()
    })

    it.each([
      ['released before this message', { updated_at: at(-10) }],
      ['stuck in the check for minutes', { status: 'checking', created_at: at(-600), updated_at: at(-600) }],
    ])('asks staff when the key was %s', async (_name, over) => {
      request(over)
      await ask('لسا مش عم يفتح')
      expect(rows()[0]).toMatchObject({ reply_id: 'handover', alert_reason: 'still_stuck' })
    })
  })

  it('answers another question that comes with a key', async () => {
    message('k', 'TEST01', -60)
    h.classify.mockResolvedValue(pick('summaries'))
    await ask('بدي ملخص')
    expect(h.release).not.toHaveBeenCalled()
    expect(rows()[0]).toMatchObject({ reply_id: 'summaries' })
  })

  it('hands over when the release bot asks staff about an unlabelled key', async () => {
    h.release.mockResolvedValue('needs_staff')
    h.classify.mockResolvedValue(pick('activation'))
    expect(await ask('TEST01 مش زابط')).toEqual(DONE)
    expect(sentTexts()).toHaveLength(1)
    expect(h.alert).not.toHaveBeenCalled()
  })

  it('leaves the message to the automations when the release bot did nothing', async () => {
    h.release.mockResolvedValue('none')
    h.classify.mockResolvedValue(pick('activation'))
    expect(await ask('TEST01 مش زابط')).toEqual(LEFT)
  })

  it('passes on a photo sent instead of the key', async () => {
    pastRow({ choice: 'activation', reply_id: 'activation_ask', awaiting: 'activation' })
    expect(await ask('', { messageType: 'image' })).toEqual(DONE)
    expect(h.alert).toHaveBeenCalledTimes(1)
    expect(h.classify).not.toHaveBeenCalled()
  })
})

describe('the greeting’s buttons', () => {
  const tap = (id: string) => ask('title', { interactiveReplyId: id, messageType: 'interactive' })

  it('opens today’s activation menu', async () => {
    expect(await tap('sup_activate')).toEqual(DONE)
    expect(h.runAutomations).toHaveBeenCalledWith({
      accountId: 'acc-1',
      triggerType: 'keyword_match',
      contactId: 'contact-1',
      context: { message_text: 'تفعيل', conversation_id: 'conv-1' },
    })
    expect(h.send).not.toHaveBeenCalled()
  })
  it('sends the summaries reply, and invites the question, without the AI', async () => {
    await tap('sup_summaries')
    expect(rows()[0]).toMatchObject({ reply_id: 'summaries' })
    h.tables.messages = []
    message('m9', 'title')
    await finish(handleSupportMessage(request('m9', 'title', { interactiveReplyId: 'sup_question', messageType: 'interactive' })))
    expect(rows()[1]).toMatchObject({ reply_id: 'ask_question' })
    expect(h.classify).not.toHaveBeenCalled()
  })
  it('belongs to the bot even when staff wrote recently', async () => {
    message('s', 'رد الموظف', -600, { sender_type: 'agent', status: 'read' })
    await tap('sup_summaries')
    expect(h.send).toHaveBeenCalledTimes(1)
  })
})

describe('preview', () => {
  beforeEach(() => vi.stubEnv('SUPPORT_BOT_MODE', 'preview'))
  const preview = (text: string, over: Partial<SupportRequest> = {}) => {
    message('m1', text)
    return finish(previewSupportMessage(request('m1', text, over)))
  }
  const untouched = () => {
    for (const mock of [h.send, h.alert, h.release, h.cancelWaits, h.runAutomations]) expect(mock).not.toHaveBeenCalled()
  }

  it('records what it would answer and touches nothing', async () => {
    h.classify.mockResolvedValue(pick('complaint'))
    await preview('خدمة سيئة')
    expect(rows()).toMatchObject([{ mode: 'preview', status: 'sent', reply_id: 'handover', alert_reason: 'complaint' }])
    untouched()
  })
  it('never releases a key', async () => {
    h.classify.mockResolvedValue(pick('activation'))
    await preview('TEST01 مش زابط')
    expect(rows()).toMatchObject([{ mode: 'preview', status: 'settled' }])
    untouched()
  })
  it('answers a contact who is live for real, and records it once', async () => {
    vi.stubEnv('SUPPORT_BOT_LIVE_CONTACT_IDS', 'contact-1')
    message('m1', 'وين صفحات الكتاب')
    expect(await finish(handleSupportMessage(request('m1', 'وين صفحات الكتاب')))).toEqual(DONE)
    await finish(previewSupportMessage(request('m1', 'وين صفحات الكتاب')))
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(rows()).toMatchObject([{ mode: 'live', status: 'sent' }])
  })
  it('leaves everyone else in preview', async () => {
    vi.stubEnv('SUPPORT_BOT_LIVE_CONTACT_IDS', 'contact-2')
    message('m1', 'سؤال')
    expect(await finish(handleSupportMessage(request('m1', 'سؤال')))).toEqual(LEFT)
    untouched()
  })
  it('does nothing when the bot is live or off', async () => {
    vi.stubEnv('SUPPORT_BOT_MODE', 'live')
    await preview('سؤال')
    expect(rows()).toHaveLength(0)
  })
  it('does not count towards the live history', async () => {
    pastRow({ mode: 'preview', reply_id: 'book_pages' })
    vi.stubEnv('SUPPORT_BOT_MODE', 'live')
    await ask('وين الصفحات')
    expect(rows().at(-1)).toMatchObject({ reply_id: 'book_pages' })
  })
})

describe('closing the chat', () => {
  const staffWrote = (seconds: number) => message('s1', 'رد الفريق', seconds, { sender_type: 'agent' })

  it.each(['thanks', 'solved'] as const)('closes it after %s', async (choice) => {
    h.classify.mockResolvedValue(pick(choice))
    await ask('شكرا')
    expect(h.close.mock.calls.map((call) => call[1])).toEqual([
      { accountId: 'acc-1', conversationId: 'conv-1', seenUntil: at(0), because: choice },
    ])
  })

  it.each(['thanks', 'solved'] as const)('also notices %s right after staff replied', async (choice) => {
    staffWrote(-60)
    h.classify.mockResolvedValue(pick(choice))
    expect(await ask('شكرا')).toEqual(DONE)
    expect(h.close).toHaveBeenCalledTimes(1)
    expect(h.send).not.toHaveBeenCalled()
    expect(rows()[0]).toMatchObject({ status: 'silent', choice })
  })

  it.each([
    ['anything else', pick('book_pages')],
    ['a message the AI could not read', null],
  ])('stays out of a chat with staff after %s', async (_name, understood) => {
    staffWrote(-60)
    h.classify.mockResolvedValue(understood)
    expect(await ask('سؤال')).toEqual(DONE)
    expect(h.close).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
    expect(h.alert).not.toHaveBeenCalled()
    expect(rows()[0]).toMatchObject({ status: 'silent', choice: null })
  })

  it('leaves it open after an ordinary answer', async () => {
    await ask('وين صفحات الكتاب')
    expect(h.close).not.toHaveBeenCalled()
  })

  it('changes nothing in preview', async () => {
    vi.stubEnv('SUPPORT_BOT_MODE', 'preview')
    h.classify.mockResolvedValue(pick('thanks'))
    message('m1', 'شكرا')
    await finish(previewSupportMessage(request('m1', 'شكرا')))
    expect(h.close).not.toHaveBeenCalled()
  })
})
