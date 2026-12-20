import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type { Awaiting, Choice } from './classify'

/**
 * Checks the AI's choices against a private set of example messages. Skipped
 * in normal runs, because it calls OpenAI and the examples are not public:
 *   SUPPORT_EVAL_FILE=cases.json SUPPORT_EVAL_KEY_FILE=key.txt npx vitest run src/lib/support-bot/eval.test.ts
 */
const { SUPPORT_EVAL_FILE: file, SUPPORT_EVAL_KEY_FILE: keyFile } = process.env

interface Case {
  messages: string[]
  earlier: string[]
  awaiting: Awaiting | null
  expected: Choice[]
  chapter?: string | null
  details?: boolean
}

const usage = vi.hoisted(() => [] as { promptTokens: number; completionTokens: number }[])
vi.mock('@/lib/ai/config', () => ({
  loadAiConfig: async () => ({
    provider: 'openai',
    model: 'unused',
    apiKey: readFileSync(keyFile as string, 'utf8').trim(),
    baseUrl: null,
  }),
}))
vi.mock('@/lib/ai/usage', () => ({
  logAiUsage: async (_db: unknown, args: { usage: (typeof usage)[number] }) => void usage.push(args.usage),
}))

describe.skipIf(!file || !keyFile)('example messages', () => {
  it('are understood', { timeout: 300_000 }, async () => {
    const { classify } = await import('./classify')
    const cases = JSON.parse(readFileSync(file as string, 'utf8')) as Case[]
    const times: number[] = []
    const wrong: string[] = []
    const missedPdf: string[] = []
    const queue = [...cases.entries()]
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [index, test] = next
        const started = Date.now()
        const got = await classify({} as never, {
          accountId: 'eval',
          conversationId: 'eval',
          earlier: test.earlier,
          current: test.messages,
          awaiting: test.awaiting,
        })
        times.push(Date.now() - started)
        const ok =
          got !== null &&
          test.expected.includes(got.choice) &&
          (test.chapter === undefined || got.choice !== 'exam_topic' || got.chapter === test.chapter) &&
          (test.details === undefined || got.detailsGiven === test.details)
        if (test.expected[0] === 'pdf' && test.expected.length === 1 && got?.choice !== 'pdf') {
          missedPdf.push(test.messages.join(' / '))
        }
        if (!ok) wrong.push(`${index} ${JSON.stringify(test.messages)} expected ${test.expected} got ${JSON.stringify(got)}`)
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker))
    times.sort((a, b) => a - b)
    const sum = (pick: (u: (typeof usage)[number]) => number) => usage.reduce((n, u) => n + pick(u), 0)
    console.log(
      [
        `${cases.length - wrong.length}/${cases.length} right`,
        `time: median ${times[times.length >> 1]} ms, slowest ${times.at(-1)} ms`,
        `tokens per message: ${Math.round(sum((u) => u.promptTokens) / usage.length)} in, ${Math.round(sum((u) => u.completionTokens) / usage.length)} out`,
        ...wrong.sort((a, b) => parseInt(a) - parseInt(b)),
      ].join('\n'),
    )
    expect(missedPdf).toEqual([])
    expect(wrong.length / cases.length).toBeLessThanOrEqual(0.1)
  })
})
