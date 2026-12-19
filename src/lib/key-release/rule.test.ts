import { describe, expect, it } from 'vitest'
import type { KeyLookup } from './client'
import { decideRelease } from './rule'

// 09:00 in Israel (winter time, UTC+2) on 20 December.
const REQUESTED = new Date('2026-12-20T07:00:00Z')
const NOW = new Date('2026-12-20T07:00:05Z')

function lookup(patch: Partial<KeyLookup> = {}, seen: string | null = null): KeyLookup {
  return {
    used: true,
    usedAt: '2026-10-01T08:00:00Z',
    version: '3',
    devices: [{ lastActivatedAt: '2026-10-01T08:00:00Z', lastSeenAt: seen, isBlocked: false }],
    releases: [],
    transfers: [],
    ...patch,
  }
}

const decide = (value: KeyLookup) => decideRelease(value, REQUESTED, NOW)

describe('decideRelease', () => {
  it('releases a key last used before the day of the request', () => {
    expect(decide(lookup({}, '2026-12-19T10:00:00Z'))).toEqual({
      action: 'release',
      lastActivityAt: '2026-12-19T10:00:00.000Z',
    })
  })

  it('releases on the activation date alone when the key was never seen', () => {
    expect(decide(lookup())).toMatchObject({ action: 'release' })
  })

  it('splits days at midnight in Israel, not UTC', () => {
    // 23:59 on the 19th, then 00:00 on the 20th, Israel time.
    expect(decide(lookup({}, '2026-12-19T21:59:59Z'))).toMatchObject({ action: 'release' })
    expect(decide(lookup({}, '2026-12-19T22:00:00Z'))).toMatchObject({ action: 'ask', reason: 'used_recently' })
  })

  it('follows summer time', () => {
    const requested = new Date('2026-07-10T07:00:00Z')
    const seen = (at: string) =>
      lookup({ usedAt: null, devices: [{ lastActivatedAt: null, lastSeenAt: at, isBlocked: false }] })
    expect(decideRelease(seen('2026-07-09T20:59:59Z'), requested, requested).action).toBe('release')
    expect(decideRelease(seen('2026-07-09T21:00:00Z'), requested, requested).action).toBe('ask')
  })

  it.each([
    ['seen today', lookup({}, '2026-12-20T05:00:00Z')],
    ['seen after the request', lookup({}, '2026-12-21T05:00:00Z')],
    ['activated today', lookup({ usedAt: '2026-12-20T05:00:00Z' })],
    ['moved today', lookup({ transfers: [{ at: '2026-12-20T05:00:00Z' }] })],
    [
      'seen today on another device',
      lookup({
        devices: [
          { lastActivatedAt: '2026-10-01T08:00:00Z', lastSeenAt: null, isBlocked: false },
          { lastActivatedAt: null, lastSeenAt: '2026-12-20T05:00:00Z', isBlocked: false },
        ],
      }),
    ],
  ])('asks staff when the key was %s', (_name, value) => {
    expect(decide(value)).toMatchObject({ action: 'ask', reason: 'used_recently' })
  })

  it('asks when an active key has no usable dates', () => {
    const value = lookup({
      usedAt: null,
      devices: [{ lastActivatedAt: 'not a date', lastSeenAt: null, isBlocked: false }],
    })
    expect(decide(value)).toEqual({ action: 'ask', reason: 'no_activity_dates', lastActivityAt: null })
  })

  it('asks when staff blocked a device for the key', () => {
    const value = lookup({
      devices: [{ lastActivatedAt: '2026-10-01T08:00:00Z', lastSeenAt: null, isBlocked: true }],
    })
    expect(decide(value)).toMatchObject({ action: 'ask', reason: 'device_blocked' })
  })

  it('releases a key only once in 30 days, counting its own releases only', () => {
    const released = (at: string, byUid: string) => lookup({ releases: [{ at, byUid }] })
    expect(decide(released('2026-11-25T08:00:00Z', 'support-bot'))).toMatchObject({
      action: 'ask',
      reason: 'released_recently',
    })
    expect(decide(released('2026-11-19T08:00:00Z', 'support-bot')).action).toBe('release')
    expect(decide(released('2026-12-18T08:00:00Z', 'staff-1')).action).toBe('release')
  })

  it('never releases a key that is not active', () => {
    expect(decide(lookup({ used: false, usedAt: null }))).toMatchObject({ action: 'ask', reason: 'not_active' })
  })

  it('treats a request right after a release as a repeat', () => {
    const value = lookup({ used: false, releases: [{ at: '2026-12-20T06:55:00Z', byUid: 'support-bot' }] })
    expect(decide(value).action).toBe('duplicate')
  })

  it('asks staff when someone else released the key, since nobody may have replied', () => {
    const value = lookup({ used: false, releases: [{ at: '2026-12-20T06:55:00Z', byUid: 'staff-1' }] })
    expect(decide(value)).toMatchObject({ action: 'ask', reason: 'not_active' })
  })
})
