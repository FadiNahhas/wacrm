import { describe, expect, it } from 'vitest'
import {
  FAILURES_BEFORE_ALERT,
  HEALTHY,
  formatNotice,
  readHealth,
  step,
  type CheckResult,
  type MonitorState,
  type Notice,
} from './monitor'

const MINUTE = 60_000
const START = Date.parse('2026-12-20T08:04:00Z')
const OK: CheckResult = { ok: true }
const DB_DOWN: CheckResult = { ok: false, cause: 'database', detail: 'database unreachable' }

/** One check per minute; returns the minute and kind of every notice. */
function run(results: CheckResult[], undeliveredAt: number[] = []) {
  let state: MonitorState | null = HEALTHY
  const sent: [number, Notice['kind']][] = []
  results.forEach((result, minute) => {
    const outcome = step(state, result, START + minute * MINUTE)
    if (outcome.notice && undeliveredAt.includes(minute)) {
      state = outcome.ifUndelivered ?? state
      return
    }
    if (outcome.notice) sent.push([minute, outcome.notice.kind])
    state = outcome.next
  })
  return sent
}
const times = (n: number, result: CheckResult) => Array.from({ length: n }, () => result)

describe('outage monitor', () => {
  it('says nothing while the app is healthy', () => {
    expect(run(times(10, OK))).toEqual([])
  })

  it('ignores a blip shorter than the threshold', () => {
    const blip = times(FAILURES_BEFORE_ALERT - 1, DB_DOWN)
    expect(run([OK, ...blip, OK, ...blip, OK])).toEqual([])
  })

  it('alerts once on the third failure in a row, then says when it is over', () => {
    expect(run([...times(20, DB_DOWN), OK, OK])).toEqual([
      [2, 'down'],
      [20, 'recovered'],
    ])
  })

  it('reminds every hour during a long outage', () => {
    expect(run(times(150, DB_DOWN))).toEqual([
      [2, 'down'],
      [62, 'still_down'],
      [122, 'still_down'],
    ])
  })

  it('tries an undelivered alert again a minute later', () => {
    expect(run(times(6, DB_DOWN), [2, 3])).toEqual([[4, 'down']])
  })

  it('tries an undelivered recovery again a minute later', () => {
    expect(run([...times(3, DB_DOWN), OK, OK, OK], [3])).toEqual([
      [2, 'down'],
      [4, 'recovered'],
    ])
  })

  it('reports the start of the outage, not the moment of the alert', () => {
    let state: MonitorState = HEALTHY
    for (let minute = 0; minute < 2; minute++) {
      state = step(state, DB_DOWN, START + minute * MINUTE).next
    }
    expect(step(state, DB_DOWN, START + 2 * MINUTE).notice).toMatchObject({ since: START })
  })

  it('announces itself on its first check only', () => {
    const first = step(null, OK, START)
    expect(first.notice).toEqual({ kind: 'started' })
    expect(step(first.next, OK, START + MINUTE).notice).toBeNull()
  })

  it('starts counting when the very first check fails', () => {
    expect(step(null, DB_DOWN, START)).toMatchObject({ notice: null, next: { failures: 1 } })
  })
})

describe('reading /api/health', () => {
  it('accepts only a healthy report', () => {
    expect(readHealth(200, { status: 'ok', checks: { database: 'ok' } })).toEqual(OK)
    expect(readHealth(200, null)).toMatchObject({ ok: false, cause: 'app' })
  })

  it('tells a database outage from an app outage', () => {
    expect(
      readHealth(503, { status: 'degraded', checks: { database: 'unreachable' } }),
    ).toEqual(DB_DOWN)
    expect(readHealth(500, null)).toEqual({ ok: false, cause: 'app', detail: 'HTTP 500' })
  })
})

describe('messages', () => {
  const options = { timeZone: 'Asia/Jerusalem', databaseUrl: 'https://example.com/db' }

  it('gives the local time and the fix for a database outage', () => {
    const text = formatNotice(
      { kind: 'down', since: START, cause: 'database', detail: '' },
      options,
    )
    expect(text).toContain('down** since 10:04')
    expect(text).toContain('Restart project')
    expect(text).toContain('<https://example.com/db>')
  })

  it('points at the deployment when the app does not answer', () => {
    const text = formatNotice(
      { kind: 'down', since: START, cause: 'app', detail: 'HTTP 500' },
      options,
    )
    expect(text).toContain('HTTP 500')
    expect(text).not.toContain('Supabase')
  })

  it('gives the length of the outage once it is over', () => {
    expect(
      formatNotice({ kind: 'recovered', since: START, until: START + 154 * MINUTE }, options),
    ).toContain('from 10:04 to 12:38 (154 min)')
  })
})
