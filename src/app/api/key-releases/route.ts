import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { listOpenKeyRequests } from '@/lib/key-release/staff'
import { isUuid } from '@/lib/api/v1/pagination'

/** Key requests in one conversation that are waiting for staff. */
export async function GET(request: Request) {
  try {
    const { accountId } = await requireRole('agent')
    const conversationId = new URL(request.url).searchParams.get('conversation_id')
    if (!conversationId || !isUuid(conversationId)) {
      return NextResponse.json({ error: 'A valid conversation is required' }, { status: 400 })
    }
    return NextResponse.json({ requests: await listOpenKeyRequests(accountId, conversationId) })
  } catch (error) {
    return toErrorResponse(error)
  }
}
