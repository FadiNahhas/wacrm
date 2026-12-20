/**
 * Decides what to tell people about an outage. Pure: the Worker in
 * `index.ts` does the fetching, the storing and the sending.
 */

/** Checks in a row that must fail before anyone is told. One per minute. */
export const FAILURES_BEFORE_ALERT = 3
export const REMINDER_INTERVAL_MS = 60 * 60 * 1000

export type CheckResult =
  | { ok: true }
  | { ok: false; cause: 'database' | 'app'; detail: string }

export interface MonitorState {
  failures: number
  failingSince: number | null
  /** When people were last told about the current outage. */
  notifiedAt: number | null
}

export type Notice =
  | { kind: 'started' }
  | { kind: 'down' | 'still_down'; since: number; cause: 'database' | 'app'; detail: string }
  | { kind: 'recovered'; since: number; until: number }

export const HEALTHY: MonitorState = { failures: 0, failingSince: null, notifiedAt: null }

export interface Step {
  notice: Notice | null
  /** State to keep when there was no notice, or it was delivered. */
  next: MonitorState
  /** State to keep when the notice could not be delivered, so it is retried. */
  ifUndelivered: MonitorState | null
}

/** `previous` is null on the very first check ever. */
export function step(previous: MonitorState | null, result: CheckResult, now: number): Step {
  const state = previous ?? HEALTHY

  if (result.ok) {
    if (state.notifiedAt !== null && state.failingSince !== null) {
      return {
        notice: { kind: 'recovered', since: state.failingSince, until: now },
        next: HEALTHY,
        ifUndelivered: state,
      }
    }
    return {
      notice: previous ? null : { kind: 'started' },
      next: HEALTHY,
      ifUndelivered: null,
    }
  }

  const failing: MonitorState = {
    failures: state.failures + 1,
    failingSince: state.failingSince ?? now,
    notifiedAt: state.notifiedAt,
  }
  const firstAlert = failing.notifiedAt === null && failing.failures >= FAILURES_BEFORE_ALERT
  const reminder =
    failing.notifiedAt !== null && now - failing.notifiedAt >= REMINDER_INTERVAL_MS
  if (!firstAlert && !reminder) return { notice: null, next: failing, ifUndelivered: failing }

  return {
    notice: {
      kind: firstAlert ? 'down' : 'still_down',
      since: failing.failingSince ?? now,
      cause: result.cause,
      detail: result.detail,
    },
    next: { ...failing, notifiedAt: now },
    ifUndelivered: failing,
  }
}

/** Reads an answer from the app's /api/health. */
export function readHealth(httpStatus: number, body: unknown): CheckResult {
  const report = body as { status?: unknown; checks?: { database?: unknown } } | null
  if (httpStatus === 200 && report?.status === 'ok') return { ok: true }
  if (report?.checks?.database === 'unreachable') {
    return { ok: false, cause: 'database', detail: 'database unreachable' }
  }
  return { ok: false, cause: 'app', detail: `HTTP ${httpStatus}` }
}

export interface MessageOptions {
  timeZone: string
  /** Page where the database project can be restarted. */
  databaseUrl?: string
}

export function formatNotice(notice: Notice, options: MessageOptions): string {
  const at = (time: number) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: options.timeZone,
      hour: '2-digit',
      minute: '2-digit',
    }).format(time)

  if (notice.kind === 'started') {
    return '✅ Outage alerts are on. You will get a message here if wacrm goes down.'
  }
  if (notice.kind === 'recovered') {
    const minutes = Math.max(1, Math.round((notice.until - notice.since) / 60_000))
    return [
      `✅ **wacrm is back up.** It was down from ${at(notice.since)} to ${at(notice.until)} (${minutes} min).`,
      'WhatsApp resends the messages that arrived in between. Some can take a while to show up.',
    ].join('\n')
  }

  const lines = [
    notice.kind === 'down'
      ? `🔴 **wacrm is down** since ${at(notice.since)}.`
      : `🔴 **wacrm is still down**, since ${at(notice.since)}.`,
  ]
  if (notice.cause === 'database') {
    lines.push(
      'The app cannot reach its database, so new WhatsApp messages do not show up in the inbox. WhatsApp resends them once it is back.',
      'To fix it, open the Supabase project settings and choose **Restart project** (not "Fast database reboot").',
    )
    if (options.databaseUrl) lines.push(`<${options.databaseUrl}>`)
  } else {
    lines.push(
      `The app itself is not answering (${notice.detail}). Check the latest deployment in Vercel.`,
    )
  }
  return lines.join('\n')
}
