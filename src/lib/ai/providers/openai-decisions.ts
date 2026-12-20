import { AiError, type AiUsage } from '../types'
import { normalizeUsage, providerHttpError, toNetworkError } from './shared'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

const DECISIONS_URL = 'https://api.openai.com/v1/decisions'
/** The only model the Decisions API supports. */
export const DECISIONS_MODEL = 'gpt-6-luna'

export type DecisionQuestion =
  | {
      type: 'choice'
      name: string
      instructions: string
      choices: { value: string; description: string }[]
    }
  | { type: 'predicate'; name: string; instructions: string }

export interface DecisionAnswer {
  type: string
  name: string | null
  /** Choice questions. */
  choice?: unknown
  confidence?: number
  /** Predicate questions: how likely it is that the answer is yes. */
  probability?: number
}

/**
 * Ask OpenAI's Decisions API fixed questions about a text. It picks from the
 * given options instead of writing, so it cannot answer off the list.
 */
export async function askOpenAiDecisions(args: {
  apiKey: string
  background: string
  input: string
  questions: DecisionQuestion[]
  timeoutMs: number
}): Promise<{ answers: DecisionAnswer[]; usage: AiUsage | null }> {
  let res: Response
  try {
    res = await fetch(DECISIONS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${args.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: DECISIONS_MODEL,
        input: [
          { role: 'developer', content: args.background },
          { role: 'user', content: args.input },
        ],
        questions: args.questions,
      }),
      signal: AbortSignal.timeout(args.timeoutMs),
    })
  } catch (err) {
    throw toNetworkError(err)
  }
  if (!res.ok) throw await providerHttpError('OpenAI', res)

  const data = (await res.json().catch(() => null)) as {
    answers?: DecisionAnswer[]
    usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number }
  } | null
  if (!Array.isArray(data?.answers)) {
    throw new AiError(t('ai.emptyResponse', { provider: 'OpenAI' }), { code: 'empty_response' })
  }
  return {
    answers: data.answers,
    usage: normalizeUsage({
      prompt: data.usage?.input_tokens,
      completion: data.usage?.output_tokens,
      total: data.usage?.total_tokens,
    }),
  }
}
