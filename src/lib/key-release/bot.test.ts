import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ACCOUNT = '11111111-1111-4111-8111-111111111111'
const h = vi.hoisted(() => ({
  inserts: [] as Record<string, unknown>[],
  updates: [] as Record<string, unknown>[],
  insertError: null as { message: string } | null,
  claimed: null as Record<string, unknown> | null,
  send: vi.fn(),
  alert: vi.fn(),
  close: vi.fn(),
}))

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      insert: (row: Record<string, unknown>) => ({
        select: () => ({
          single: async () => {
            if (h.insertError) return { data: null, error: h.insertError }
            h.inserts.push(row)
            return { data: { id: `row-${h.inserts.length}` }, error: null }
          },
        }),
      }),
      update: (patch: Record<string, unknown>) => {
        h.updates.push(patch)
        const chain = {
          eq: () => chain,
          or: () => chain,
          select: () => chain,
          maybeSingle: async () => ({ data: h.claimed, error: null }),
          then: (resolve: (value: { error: null }) => unknown) => resolve({ error: null }),
        }
        return chain
      },
    }),
  }),
}))
vi.mock('@/lib/automations/meta-send', () => ({ engineSendText: h.send }))
vi.mock('@/lib/conversations/close', () => ({ closeSettledChat: h.close }))
vi.mock('@/lib/webhooks/pinned-fetch', () => ({ pinnedFetch: h.alert }))

import { handleInboundKeyRequest, hasLabeledKeyOrMarketingCopy } from './bot'
import { decideKeyRequest } from './staff'

const OLD = '2026-12-01T08:00:00Z'
const TODAY = '2026-12-20T05:00:00Z'

type Reply = { status?: number; body: unknown } | 'network'
let lookups: Record<string, Reply[]>
let releases: Reply[]
let calls: { path: string; body: Record<string, unknown>; auth: string | null }[]

const key = (seen: string | null, patch: Record<string, unknown> = {}) => ({
  body: {
    key: { used: true, usedAt: OLD, version: '3', ...patch },
    devices: [{ lastActivatedAt: OLD, lastSeenAt: seen, isBlocked: false }],
    releases: [],
    transfers: [],
  },
})
const free = (releasedAt: string | null) => ({
  body: {
    key: { used: false, usedAt: null, version: '4' },
    devices: [],
    releases: releasedAt ? [{ at: releasedAt, by: { uid: 'support-bot' } }] : [],
    transfers: [],
  },
})

const request = (text: string) => ({
  accountId: ACCOUNT,
  userId: 'user-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  messageId: 'msg-1',
  text,
  receivedAt: '2026-12-20T07:00:00Z',
})
const ASK = 'مرحبًا، لا أستطيع نقل كتابي. مفتاح التفعيل: ABC123'
const released = () => calls.filter((call) => call.path === 'release')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-12-20T07:00:05Z')
  vi.stubEnv('KEY_RELEASE_BOT_MODE', 'live')
  vi.stubEnv('KEY_RELEASE_ACCOUNT_ID', ACCOUNT)
  vi.stubEnv('KEY_SYSTEM_API_URL', 'https://keys.example.com/')
  vi.stubEnv('KEY_SYSTEM_BOT_TOKEN', 'bot.v1.test')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://crm.example.com')
  vi.stubEnv('AUTOMATION_WEBHOOK_URLS', JSON.stringify({ [ACCOUNT]: { support_discord: 'https://discord.example/hook' } }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  h.inserts = []
  h.updates = []
  h.insertError = null
  h.claimed = { activation_key: 'ABC123', reason: 'used_recently', conversation_id: 'conv-1', contact_id: 'contact-1' }
  h.send.mockReset().mockResolvedValue({ whatsapp_message_id: 'wamid' })
  h.close.mockReset().mockResolvedValue(true)
  h.alert.mockReset().mockResolvedValue({ ok: true, status: 204 })
  lookups = { ABC123: [key(OLD)] }
  releases = []
  calls = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.split('/').pop() as string
    const body = JSON.parse(init.body as string)
    calls.push({ path, body, auth: new Headers(init.headers).get('authorization') })
    const queue = path === 'lookup' ? lookups[body.key] : releases
    const reply = path === 'lookup' && queue?.length === 1 ? queue[0] : queue?.shift()
    if (reply === 'network') throw new TypeError('fetch failed')
    if (!reply) {
      return path === 'release'
        ? Response.json({ success: true })
        : Response.json({ code: 'KEY_NOT_FOUND' }, { status: 404 })
    }
    return Response.json(reply.body, { status: reply.status ?? 200 })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('handleInboundKeyRequest', () => {
  it('releases an idle key, sends the usual reply and settles the message', async () => {
    expect(await handleInboundKeyRequest(request(ASK))).toBe('settled')
    expect(released()).toMatchObject([{ auth: 'Bearer bot.v1.test', body: { key: 'ABC123', expectedVersion: '3' } }])
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0][0].text).toMatch(/^تم تحرير مفتاحك، يمكنك تفعيله على جهازك\./)
    expect(h.updates[0]).toMatchObject({ status: 'released' })
    expect(h.alert).not.toHaveBeenCalled()
  })

  it('asks staff instead of releasing a key used today', async () => {
    lookups.ABC123 = [key(TODAY)]
    expect(await handleInboundKeyRequest(request(ASK))).toBe('needs_staff')
    expect(released()).toHaveLength(0)
    expect(h.send).not.toHaveBeenCalled()
    expect(h.updates[0]).toMatchObject({ status: 'pending', reason: 'used_recently' })
    const { content } = JSON.parse(h.alert.mock.calls[0][1].body)
    expect(content).toContain('ABC123: the key was used on the day of the request')
    expect(content).toContain('https://crm.example.com/inbox?c=conv-1')
  })

  it('preview records the decision and does nothing else', async () => {
    vi.stubEnv('KEY_RELEASE_BOT_MODE', 'preview')
    expect(await handleInboundKeyRequest(request(ASK))).toBe('none')
    expect(h.updates[0]).toMatchObject({ status: 'preview', reason: 'release' })
    expect(released()).toHaveLength(0)
    expect(h.send).not.toHaveBeenCalled()
    expect(h.alert).not.toHaveBeenCalled()
  })

  it.each([
    ['the mode is off', 'KEY_RELEASE_BOT_MODE', 'off'],
    ['the mode is misspelt', 'KEY_RELEASE_BOT_MODE', 'Live!'],
    ['the account is another tenant', 'KEY_RELEASE_ACCOUNT_ID', 'other'],
    ['the token is missing', 'KEY_SYSTEM_BOT_TOKEN', ''],
    ['the address is not https', 'KEY_SYSTEM_API_URL', 'http://keys.example.com'],
  ])('does nothing when %s', async (_name, variable, value) => {
    vi.stubEnv(variable, value)
    expect(await handleInboundKeyRequest(request(ASK))).toBe('none')
    expect(calls).toHaveLength(0)
    expect(h.inserts).toHaveLength(0)
  })

  it('ignores messages without a labelled key, and expired marketing copies', async () => {
    expect(await handleInboundKeyRequest(request('ABC123'))).toBe('none')
    expect(
      await handleInboundKeyRequest(
        request('أحتاج مساعدة في مفتاح التفعيل ABC123. تظهر لي رسالة: انتهت صلاحية النسخة التسويقية'),
      ),
    ).toBe('none')
    expect(calls).toHaveLength(0)
  })

  it('checks an unlabelled key only when the caller names it', async () => {
    expect(await handleInboundKeyRequest({ ...request('ABC123'), unlabeledKeys: ['ABC123'] })).toBe('settled')
    expect(released().map((call) => call.body.key)).toEqual(['ABC123'])
  })

  it('leaves a marketing copy alone even when a key is named', async () => {
    const text = 'انتهت صلاحية النسخة التسويقية ABC123'
    expect(await handleInboundKeyRequest({ ...request(text), unlabeledKeys: ['ABC123'] })).toBe('none')
    expect(calls).toHaveLength(0)
  })

  it('does not release when the request cannot be recorded, such as a repeated delivery', async () => {
    h.insertError = { message: 'duplicate key value' }
    expect(await handleInboundKeyRequest(request(ASK))).toBe('none')
    expect(calls).toHaveLength(0)
  })

  it('decides again when the key changed between lookup and release', async () => {
    lookups.ABC123 = [key(OLD), key(TODAY)]
    releases = [{ status: 409, body: { code: 'KEY_STATE_CHANGED' } }]
    expect(await handleInboundKeyRequest(request(ASK))).toBe('needs_staff')
    expect(released()).toHaveLength(1)
    expect(h.updates[0]).toMatchObject({ status: 'pending', reason: 'used_recently' })
  })

  it('stays quiet when the same request arrives again after a release', async () => {
    lookups.ABC123 = [free('2026-12-20T06:58:00Z')]
    expect(await handleInboundKeyRequest(request(ASK))).toBe('settled')
    expect(h.send).not.toHaveBeenCalled()
    expect(h.alert).not.toHaveBeenCalled()
  })

  it.each([
    ['the key system is down', 'network' as Reply],
    ['the bot is refused', { status: 403, body: { code: 'AUTH_INVALID' } }],
    ['the answer has no activity data', { body: { key: { used: true, version: '1' }, devices: [] } }],
  ])('asks staff when %s', async (_name, reply) => {
    lookups.ABC123 = [reply]
    expect(await handleInboundKeyRequest(request(ASK))).toBe('needs_staff')
    expect(released()).toHaveLength(0)
    expect(h.updates[0]).toMatchObject({ status: 'pending', reason: 'error' })
  })

  it('handles several books, naming the freed ones when others wait', async () => {
    lookups = { ABC123: [key(OLD)], XYZ789: [key(TODAY)] }
    const text = 'لا أستطيع نقل كتبي\nمفتاح التفعيل: ABC123\nمفتاح التفعيل: XYZ789'
    expect(await handleInboundKeyRequest(request(text))).toBe('needs_staff')
    expect(released().map((call) => call.body.key)).toEqual(['ABC123'])
    expect(h.send.mock.calls[0][0].text).toContain('تم تحرير المفتاح ABC123')
    expect(h.send.mock.calls[0][0].text).not.toContain('XYZ789')
  })

  it('tells staff when the key was freed but the reply failed', async () => {
    h.send.mockRejectedValue(new Error('Meta down'))
    expect(await handleInboundKeyRequest(request(ASK))).toBe('needs_staff')
    expect(h.updates[0]).toMatchObject({ status: 'released' })
    expect(JSON.parse(h.alert.mock.calls[0][1].body).content).toContain('the customer could not be told')
  })
})

describe('hasLabeledKeyOrMarketingCopy', () => {
  it.each([
    [ASK, true],
    ['انتهت صلاحية النسخة التسويقية', true],
    ['ABC123', false],
    ['أريد ملخص الفصل', false],
  ])('%s -> %s', (text, expected) => {
    expect(hasLabeledKeyOrMarketingCopy(text)).toBe(expected)
  })
})

describe('decideKeyRequest', () => {
  const decide = (action: 'release' | 'dismiss') =>
    decideKeyRequest({ accountId: ACCOUNT, userId: 'user-2', requestId: 'row-1', action })

  it('releases on approval even though the key was used today', async () => {
    lookups.ABC123 = [key(TODAY)]
    expect(await decide('release')).toEqual({ result: 'released', replied: true })
    expect(released()).toHaveLength(1)
    expect(h.updates.at(-1)).toMatchObject({ status: 'released', decided_by: 'user-2' })
  })

  it('only replies when the key is already free', async () => {
    lookups.ABC123 = [free(null)]
    expect(await decide('release')).toEqual({ result: 'released', replied: true })
    expect(released()).toHaveLength(0)
  })

  it('does nothing when someone else already took the request', async () => {
    h.claimed = null
    expect(await decide('release')).toEqual({ result: 'gone' })
    expect(calls).toHaveLength(0)
  })

  it('puts the request back when the release fails', async () => {
    releases = ['network']
    expect(await decide('release')).toEqual({ result: 'failed', code: 'NETWORK' })
    expect(h.updates.at(-1)).toMatchObject({ status: 'pending' })
    expect(h.send).not.toHaveBeenCalled()
  })

  it('refuses to release a key that is not active', async () => {
    h.claimed = { ...h.claimed, reason: 'not_active' }
    expect(await decide('release')).toEqual({ result: 'failed', code: 'NOT_RELEASABLE' })
    expect(calls).toHaveLength(0)
  })

  it('dismisses without touching the key', async () => {
    expect(await decide('dismiss')).toEqual({ result: 'dismissed' })
    expect(calls).toHaveLength(0)
  })
})

describe('closing the chat', () => {
  const closing = () => h.close.mock.calls.map((call) => call[1])

  it('closes it after a release, once the customer was told', async () => {
    h.close.mockImplementation(async () => {
      expect(h.send).toHaveBeenCalledTimes(1)
      return true
    })
    await handleInboundKeyRequest(request(ASK))
    expect(closing()).toEqual([
      {
        accountId: ACCOUNT,
        conversationId: 'conv-1',
        seenUntil: '2026-12-20T07:00:00Z',
        because: 'key_released',
        keys: ['ABC123'],
      },
    ])
  })

  it('closes it again when the same request was sent twice', async () => {
    lookups.ABC123 = [free('2026-12-20T06:59:00Z')]
    expect(await handleInboundKeyRequest(request(ASK))).toBe('settled')
    expect(closing()).toHaveLength(1)
  })

  it.each([
    ['staff have to decide', () => (lookups.ABC123 = [key(TODAY)])],
    ['the customer could not be told', () => h.send.mockRejectedValue(new Error('meta down'))],
    ['the bot is in preview', () => vi.stubEnv('KEY_RELEASE_BOT_MODE', 'preview')],
  ])('leaves it open when %s', async (_name, arrange) => {
    arrange()
    await handleInboundKeyRequest(request(ASK))
    expect(h.close).not.toHaveBeenCalled()
  })

  const byStaff = (action: 'release' | 'dismiss') =>
    decideKeyRequest({ accountId: ACCOUNT, userId: 'user-1', requestId: 'req-1', action })

  it('closes it after staff approve a release', async () => {
    expect(await byStaff('release')).toEqual({ result: 'released', replied: true })
    expect(closing()).toMatchObject([
      { conversationId: 'conv-1', seenUntil: '2026-12-20T07:00:05.000Z', because: 'key_released', keys: ['ABC123'] },
    ])
  })

  it('leaves it open when staff dismiss, or the reply fails', async () => {
    await byStaff('dismiss')
    h.send.mockRejectedValue(new Error('meta down'))
    await byStaff('release')
    expect(h.close).not.toHaveBeenCalled()
  })
})
