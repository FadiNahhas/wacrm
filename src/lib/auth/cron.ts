import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'

/**
 * Check the `x-cron-secret` header against the configured scheduler
 * secrets. Returns the response to send when the caller is refused, or
 * null when it may proceed.
 */
export function refuseUnlessCron(request: Request): NextResponse | null {
  const secrets = [
    process.env.AUTOMATION_CRON_SECRET,
    process.env.AUTOMATION_CRON_SECRET_GITHUB,
    process.env.AUTOMATION_CRON_SECRET_SUPABASE,
  ].filter((value): value is string => Boolean(value))
  if (secrets.length === 0) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const authorized = secrets.some((secret) => {
    const expected = Buffer.from(secret)
    return supplied.length === expected.length && timingSafeEqual(supplied, expected)
  })
  return authorized ? null : NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
}
