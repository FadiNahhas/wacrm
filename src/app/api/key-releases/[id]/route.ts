import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { decideKeyRequest } from '@/lib/key-release/staff'
import { isUuid } from '@/lib/api/v1/pagination'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

/** Staff decision on a waiting key request: `{ action: 'release' | 'dismiss' }`. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`send:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await params
    const body = (await request.json().catch(() => null)) as { action?: unknown } | null
    const action = body?.action
    if (!isUuid(id) || (action !== 'release' && action !== 'dismiss')) {
      return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    }
    const outcome = await decideKeyRequest({ accountId, userId, requestId: id, action })
    if (outcome.result === 'gone') return NextResponse.json(outcome, { status: 409 })
    if (outcome.result === 'failed') {
      console.error('[key-release] staff release failed:', outcome.code)
      return NextResponse.json(outcome, { status: 502 })
    }
    return NextResponse.json(outcome)
  } catch (error) {
    return toErrorResponse(error)
  }
}
