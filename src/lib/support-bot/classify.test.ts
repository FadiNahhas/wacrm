import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ loadAiConfig: vi.fn(), logAiUsage: vi.fn() }))
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('@/lib/ai/usage', () => ({ logAiUsage: h.logAiUsage }))

import { classify } from './classify'

const db = {} as never
const run = (over: Partial<Parameters<typeof classify>[1]> = {}) =>
  classify(db, {
    accountId: 'acc-1',
    conversationId: 'conv-1',
    earlier: [],
    current: ['بدي ملخص'],
    awaiting: null,
    ...over,
  })
const answer = (content: unknown, status = 200) =>
  Response.json(
    { choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] },
    { status },
  )
let fetchMock: ReturnType<typeof vi.fn>
const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  h.loadAiConfig.mockReset().mockResolvedValue({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', baseUrl: null })
  h.logAiUsage.mockReset()
  fetchMock = vi.fn().mockResolvedValue(answer({ choice: 'summaries', chapter: null, details_given: false }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('classify', () => {
  it('returns the choice the AI made', async () => {
    fetchMock.mockResolvedValue(
      answer({ choice: 'exam_topic', chapter: 'g8-french-revolution', details_given: true }),
    )
    expect(await run()).toEqual({ choice: 'exam_topic', chapter: 'g8-french-revolution', detailsGiven: true })
  })

  it('drops a chapter that is not on the list', async () => {
    fetchMock.mockResolvedValue(answer({ choice: 'exam_topic', chapter: 'g8-space', details_given: false }))
    expect(await run()).toMatchObject({ choice: 'exam_topic', chapter: null })
  })

  it.each([
    ['a choice off the list', { choice: 'send_pdf', chapter: null, details_given: false }],
    ['text instead of a choice', 'مرحبا'],
    ['an empty answer', ''],
    ['an object without a choice', {}],
    ['null', 'null'],
  ])('gives up on %s', async (_name, content) => {
    fetchMock.mockResolvedValue(answer(content))
    expect(await run()).toBeNull()
  })

  it.each([
    ['no AI settings', () => h.loadAiConfig.mockResolvedValue(null)],
    ['another provider', () => h.loadAiConfig.mockResolvedValue({ provider: 'anthropic', model: 'x', apiKey: 'k' })],
    ['an unreadable key', () => h.loadAiConfig.mockRejectedValue(new Error('decrypt'))],
    ['a server error', () => fetchMock.mockResolvedValue(answer('', 500))],
    ['a timeout', () => fetchMock.mockRejectedValue(new DOMException('late', 'TimeoutError'))],
  ])('gives up on %s without throwing', async (_name, arrange) => {
    arrange()
    expect(await run()).toBeNull()
  })

  it('sends no personal details', async () => {
    await run({
      earlier: ['مفتاح التفعيل: TEST01\nالاسم: عمر مثال'],
      current: ['رقمي 0521234567 وبدي ملخص'],
    })
    const body = fetchMock.mock.calls[0][1].body as string
    for (const secret of ['TEST01', 'عمر', '0521234567', 'conv-1', 'acc-1']) expect(body).not.toContain(secret)
    expect(body).toContain('وبدي ملخص')
  })

  it('asks for a strict answer and allows ten seconds', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    await run()
    expect(timeout).toHaveBeenCalledWith(10_000)
    expect(sent().response_format).toMatchObject({ type: 'json_schema', json_schema: { strict: true } })
  })

  it('tells the AI which question is still open', async () => {
    await run({ awaiting: 'printed_copy' })
    const open = JSON.stringify(sent().messages)
    fetchMock.mockClear()
    await run({ awaiting: null })
    expect(open).not.toBe(JSON.stringify(sent().messages))
  })
})
