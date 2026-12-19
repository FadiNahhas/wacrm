import type { KeyReleaseConfig } from './config'

export interface KeyLookup {
  used: boolean
  usedAt: string | null
  version: string
  devices: { lastActivatedAt: string | null; lastSeenAt: string | null; isBlocked: boolean }[]
  releases: { at: string | null; byUid: string | null }[]
  transfers: { at: string | null }[]
}

/** `code` is the key system's own error code, or NETWORK / BAD_RESPONSE. */
export class KeySystemError extends Error {
  constructor(readonly code: string) {
    super(`key system: ${code}`)
  }
}

const TIMEOUT_MS = 15_000

async function post(config: KeyReleaseConfig, path: string, body: unknown): Promise<unknown> {
  let response: Response
  let json: unknown
  try {
    response = await fetch(`${config.apiUrl}/api/v1/activations/support/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    json = await response.json().catch(() => null)
  } catch {
    throw new KeySystemError('NETWORK')
  }
  if (!response.ok) {
    const code = (json as { code?: unknown } | null)?.code
    throw new KeySystemError(typeof code === 'string' ? code : `HTTP_${response.status}`)
  }
  return json
}

const text = (value: unknown) => (typeof value === 'string' ? value : null)
const rows = (value: unknown) => (Array.isArray(value) ? (value as Record<string, unknown>[]) : null)

export async function lookupKey(config: KeyReleaseConfig, key: string): Promise<KeyLookup> {
  const body = (await post(config, 'lookup', { key })) as Record<string, unknown> | null
  const found = body?.key as Record<string, unknown> | undefined
  const devices = rows(body?.devices)
  const releases = rows(body?.releases)
  const transfers = rows(body?.transfers)
  // The release rule needs all of these. Guessing around a missing one could
  // free a key that is in use.
  if (typeof found?.used !== 'boolean' || typeof found.version !== 'string' || !devices || !releases || !transfers) {
    throw new KeySystemError('BAD_RESPONSE')
  }
  return {
    used: found.used,
    usedAt: text(found.usedAt),
    version: found.version,
    devices: devices.map((device) => ({
      lastActivatedAt: text(device.lastActivatedAt),
      lastSeenAt: text(device.lastSeenAt),
      isBlocked: device.isBlocked === true,
    })),
    releases: releases.map((release) => ({
      at: text(release.at),
      byUid: text((release.by as Record<string, unknown> | null)?.uid),
    })),
    transfers: transfers.map((transfer) => ({ at: text(transfer.at) })),
  }
}

/** Fails with KEY_STATE_CHANGED if anything happened to the key since `version`. */
export async function releaseKey(
  config: KeyReleaseConfig,
  key: string,
  version: string,
  reason: string,
): Promise<void> {
  await post(config, 'release', { key, expectedVersion: version, reason: reason.slice(0, 500) })
}
