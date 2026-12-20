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

type Question = { type: string; name: string; choices?: { value: string }[] }
/** What the AI thinks: options by name, and how likely each yes/no question is. */
interface Opinion {
  topic?: string
  confidence?: number
  chapter?: string
  chapterConfidence?: number
  yes?: Record<string, number>
  refuse?: string
}
let opinion: Opinion
const usage = { input_tokens: 2600, output_tokens: 0, total_tokens: 2600 }
const respond = (_url: string, init: { body: string }) => {
  const { questions } = JSON.parse(init.body) as { questions: Question[] }
  const answers = questions.map(({ type, name }) => {
    if (opinion.refuse === name) return { type: 'refusal', name }
    if (type === 'predicate') return { type, name, probability: opinion.yes?.[name] ?? 0.01 }
    return name === 'topic'
      ? { type, name, choice: opinion.topic ?? 'summaries', confidence: opinion.confidence ?? 0.9, probabilities: [] }
      : { type, name, choice: opinion.chapter ?? 'none', confidence: opinion.chapterConfidence ?? 0.9, probabilities: [] }
  })
  return Promise.resolve(Response.json({ model: 'gpt-6-luna', answers, usage }))
}
let fetchMock: ReturnType<typeof vi.fn>
const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  h.loadAiConfig.mockReset().mockResolvedValue({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', baseUrl: null })
  h.logAiUsage.mockReset()
  opinion = {}
  fetchMock = vi.fn(respond)
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('what the answers mean', () => {
  it.each([
    ['one clear topic', { topic: 'book_pages' }, { choice: 'book_pages' }],
    ['a topic with a chapter', { topic: 'summaries', chapter: 'g8-french-revolution' }, { choice: 'exam_topic', chapter: 'g8-french-revolution' }],
    ['a doubtful chapter', { topic: 'summaries', chapter: 'g8-french-revolution', chapterConfidence: 0.4 }, { choice: 'summaries', chapter: null }],
    ['a chapter with another topic', { topic: 'worksheet', chapter: 'g7-crusades' }, { choice: 'worksheet', chapter: null }],
    ['a doubtful topic', { topic: 'activation', confidence: 0.2 }, { choice: 'other' }],
    ['several requests', { topic: 'printed_copy', yes: { several: 0.8 } }, { choice: 'other' }],
    ['only chasing an answer', { topic: 'chasing' }, { choice: 'other' }],
    ['anger, whatever the topic', { topic: 'activation', yes: { angry: 0.6 } }, { choice: 'complaint' }],
    ['a file of the book, whatever the topic', { topic: 'teacher_guide', yes: { file: 0.7 } }, { choice: 'pdf' }],
    ['a file of the book, even when doubtful', { topic: 'pdf', confidence: 0.2 }, { choice: 'pdf' }],
    ['a file of the book, even when angry', { topic: 'chasing', yes: { angry: 0.9, file: 0.9 } }, { choice: 'pdf' }],
    ['a file of the book, among several requests', { topic: 'summaries', yes: { several: 0.9, file: 0.9 } }, { choice: 'pdf' }],
  ] as [string, Opinion, object][])('%s', async (_name, given, expected) => {
    opinion = given
    expect(await run()).toMatchObject(expected)
  })

  it.each([
    ['printed_copy', 'school_or_grade', true],
    ['digital_school_copy', 'school_or_grade', true],
    ['worksheet', 'activity_named', true],
    ['printed_copy', 'activity_named', false],
    ['worksheet', 'school_or_grade', false],
  ])('details for %s come from "%s": %s', async (topic, question, expected) => {
    opinion = { topic, yes: { [question]: 0.9 } }
    expect(await run()).toMatchObject({ choice: topic, detailsGiven: expected })
  })

  describe('with an open question', () => {
    it('an answer is an answer, even when the topic is doubtful', async () => {
      opinion = { topic: 'other', confidence: 0.2, yes: { answers: 0.9 } }
      expect(await run({ awaiting: 'printed_copy' })).toMatchObject({ choice: 'answers_question' })
    })
    it('a device is an answer we have a reply for', async () => {
      opinion = { topic: 'install_ios', yes: { answers: 0.9 } }
      expect(await run({ awaiting: 'device' })).toMatchObject({ choice: 'install_ios' })
    })
    it('a new subject is not an answer', async () => {
      opinion = { topic: 'summaries' }
      expect(await run({ awaiting: 'printed_copy' })).toMatchObject({ choice: 'summaries' })
    })
    it('is the only time the question is asked', async () => {
      await run()
      expect(sent().questions.map((q: Question) => q.name)).not.toContain('answers')
    })
  })
})

describe('classify', () => {
  it('gives up when a question is refused', async () => {
    opinion = { refuse: 'file' }
    expect(await run()).toBeNull()
  })

  it('gives up on an option that was not offered', async () => {
    opinion = { topic: 'send_pdf' }
    expect(await run()).toBeNull()
  })

  it.each([
    ['no AI settings', () => h.loadAiConfig.mockResolvedValue(null)],
    ['another provider', () => h.loadAiConfig.mockResolvedValue({ provider: 'anthropic', model: 'x', apiKey: 'k' })],
    ['an unreadable key', () => h.loadAiConfig.mockRejectedValue(new Error('decrypt'))],
    ['a server error', () => fetchMock.mockResolvedValue(Response.json({ error: { message: 'down' } }, { status: 500 }))],
    ['an answer that is not JSON', () => fetchMock.mockResolvedValue(new Response('<html>'))],
    ['an answer without answers', () => fetchMock.mockResolvedValue(Response.json({}))],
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

  it('removes personal details before cutting a long message', async () => {
    await run({ current: [`${'ا'.repeat(995)} 0521234567`] })
    expect(fetchMock.mock.calls[0][1].body).not.toContain('0521')
  })

  it('uses the saved key, allows ten seconds and records the cost', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    await run()
    expect(timeout).toHaveBeenCalledWith(10_000)
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/decisions')
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer sk-test')
    expect(h.logAiUsage.mock.calls[0][1]).toMatchObject({
      accountId: 'acc-1',
      conversationId: 'conv-1',
      model: 'gpt-6-luna',
      usage: { promptTokens: 2600, completionTokens: 0, totalTokens: 2600 },
    })
  })

  it('tells the AI which question is still open', async () => {
    await run({ awaiting: 'printed_copy' })
    const open = JSON.stringify(sent().input)
    fetchMock.mockClear()
    await run({ awaiting: null })
    expect(open).not.toBe(JSON.stringify(sent().input))
  })
})
