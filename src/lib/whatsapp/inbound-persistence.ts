/**
 * Saving an inbound delivery before Meta is told "received".
 *
 * Meta redelivers a webhook that is not answered with a 200, with growing
 * delays, for up to seven days. Answering 200 first and saving afterwards
 * throws that away: a message that arrives while the database is
 * unreachable is gone for good. So the route saves first and answers 503
 * when a save fails in a way a later attempt could fix. A redelivery of
 * something already saved is ignored by the unique index on
 * (conversation_id, message_id).
 */

/** Work that must not delay the answer to Meta: media copies, bots, webhooks. */
export type FollowUp = () => Promise<void>

/**
 * How long the route spends saving before it gives up and asks for a
 * redelivery. Meta does not document its own timeout; around 20 seconds has
 * been observed, and answering before it keeps the outcome ours to choose.
 */
export const PERSIST_DEADLINE_MS = 12_000

export class InboundNotSavedError extends Error {
  constructor(step: string, cause: unknown) {
    const detail =
      cause && typeof cause === 'object' && 'message' in cause
        ? String((cause as { message: unknown }).message)
        : String(cause)
    super(`${step}: ${detail}`, { cause })
    this.name = 'InboundNotSavedError'
  }
}

/**
 * True when the row itself is unacceptable (SQLSTATE class 22, a NOT NULL or
 * a CHECK violation). Sending the same payload again cannot succeed, so
 * asking Meta to keep trying for a week would only add noise.
 */
export function isPermanentDbError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^(22...|23502|23514)$/.test(code)
}

/** Throws when a redelivery could succeed; returns when it never will. */
export function throwIfRetryable(step: string, error: unknown): void {
  if (!isPermanentDbError(error)) throw new InboundNotSavedError(step, error)
}

/** Resolves to `fallback` if `work` is still running after `ms`. */
export async function withDeadline<T, F>(
  work: Promise<T>,
  ms: number,
  fallback: F,
): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<F>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
