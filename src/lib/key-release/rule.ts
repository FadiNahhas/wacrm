import type { KeyLookup } from './client'

/**
 * The owner's rule: a key whose last activity is from before the day of the
 * request is released on its own; anything else waits for staff.
 */
export type KeyDecision =
  | { action: 'release'; lastActivityAt: string }
  | { action: 'ask'; reason: AskReason; lastActivityAt: string | null }
  | { action: 'duplicate'; lastActivityAt: string | null }

export type AskReason =
  | 'used_recently'
  | 'released_recently'
  | 'no_activity_dates'
  | 'device_blocked'
  | 'not_active'
  | 'not_found'
  | 'error'

/** Reasons where the key is (or may be) active, so staff can release it. */
export const RELEASABLE_REASONS: readonly AskReason[] = [
  'used_recently',
  'released_recently',
  'no_activity_dates',
  'device_blocked',
  'error',
]

/** The key system records this id for every release the bot makes. */
const BOT_UID = 'support-bot'
const TIME_ZONE = 'Asia/Jerusalem'
const DAY_MS = 24 * 60 * 60 * 1000
const BOT_RELEASE_GAP_MS = 30 * DAY_MS
/** Customers often send the same request twice in a row. */
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const times = (values: (string | null)[]) =>
  values.map((value) => (value ? Date.parse(value) : NaN)).filter((ms) => !Number.isNaN(ms))

export function decideRelease(lookup: KeyLookup, requestedAt: Date, now: Date): KeyDecision {
  const activity = times([
    ...(lookup.used ? [lookup.usedAt] : []),
    ...lookup.devices.flatMap((device) => [device.lastActivatedAt, device.lastSeenAt]),
    ...lookup.transfers.map((transfer) => transfer.at),
  ])
  const latest = activity.length ? Math.max(...activity) : null
  const lastActivityAt = latest === null ? null : new Date(latest).toISOString()

  const botReleases = times(
    lookup.releases.filter((release) => release.byUid === BOT_UID).map((release) => release.at),
  )

  if (!lookup.used) {
    // Only the bot's own releases: it answered those. One made by hand in the
    // admin panel may still need a reply.
    if (botReleases.some((at) => now.getTime() - at < DUPLICATE_WINDOW_MS)) {
      return { action: 'duplicate', lastActivityAt }
    }
    return { action: 'ask', reason: 'not_active', lastActivityAt }
  }
  if (lookup.devices.some((device) => device.isBlocked)) {
    return { action: 'ask', reason: 'device_blocked', lastActivityAt }
  }
  if (latest === null || lastActivityAt === null) {
    return { action: 'ask', reason: 'no_activity_dates', lastActivityAt: null }
  }
  // en-CA gives YYYY-MM-DD, so the days compare as text.
  if (dayFormat.format(latest) >= dayFormat.format(requestedAt)) {
    return { action: 'ask', reason: 'used_recently', lastActivityAt }
  }
  if (botReleases.some((at) => now.getTime() - at < BOT_RELEASE_GAP_MS)) {
    return { action: 'ask', reason: 'released_recently', lastActivityAt }
  }
  return { action: 'release', lastActivityAt }
}
