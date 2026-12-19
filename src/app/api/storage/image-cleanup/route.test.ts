import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  stored: [] as string[],
  removeCalls: [] as { bucket: string; names: string[] }[],
  rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
  listError: null as { message: string } | null,
  removeError: null as { message: string } | null,
  removesNothing: false,
}))

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      h.rpcCalls.push({ name, args })
      if (name === 'list_expired_chat_images') {
        if (h.listError) return { data: null, error: h.listError }
        return {
          data: h.stored.slice(0, args.p_limit as number).map((n) => ({ name: n })),
          error: null,
        }
      }
      return { data: 3, error: null }
    },
    storage: {
      from: (bucket: string) => ({
        remove: async (names: string[]) => {
          h.removeCalls.push({ bucket, names })
          if (h.removeError) return { data: null, error: h.removeError }
          if (h.removesNothing) return { data: [], error: null }
          h.stored = h.stored.filter((n) => !names.includes(n))
          return { data: names.map((n) => ({ name: n })), error: null }
        },
      }),
    },
  }),
}))

import { GET, POST } from './route'

function request(method: 'GET' | 'POST', secret = 'cron-secret') {
  return new Request('http://localhost/api/storage/image-cleanup', {
    method,
    headers: { 'x-cron-secret': secret },
  })
}

const images = (count: number) => Array.from({ length: count }, (_, i) => `account-a/${i}.jpg`)
const called = (name: string) => h.rpcCalls.filter((c) => c.name === name)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-12-25T01:00:00.000Z')
  vi.stubEnv('AUTOMATION_CRON_SECRET', 'cron-secret')
  vi.stubEnv('AUTOMATION_CRON_SECRET_GITHUB', '')
  vi.stubEnv('AUTOMATION_CRON_SECRET_SUPABASE', '')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  Object.assign(h, {
    stored: [],
    removeCalls: [],
    rpcCalls: [],
    listError: null,
    removeError: null,
    removesNothing: false,
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('/api/storage/image-cleanup', () => {
  it.each([GET, POST])('refuses a wrong secret without touching storage', async (handler) => {
    h.stored = images(1)
    expect((await handler(request('POST', 'wrong'))).status).toBe(401)
    expect(h.rpcCalls).toHaveLength(0)
    expect(h.removeCalls).toHaveLength(0)
  })

  it('is off when no scheduler secret is configured', async () => {
    vi.stubEnv('AUTOMATION_CRON_SECRET', '')
    expect((await POST(request('POST', ''))).status).toBe(503)
  })

  it('previews without deleting', async () => {
    h.stored = images(4)
    const res = await GET(request('GET'))
    expect(await res.json()).toEqual({
      before: '2026-12-18T01:00:00.000Z',
      would_delete: 4,
      capped: false,
    })
    expect(h.removeCalls).toHaveLength(0)
    expect(h.stored).toHaveLength(4)
  })

  it('deletes every batch from chat-media, then clears the dead links', async () => {
    h.stored = images(1200)
    const res = await POST(request('POST'))
    expect(await res.json()).toEqual({
      before: '2026-12-18T01:00:00.000Z',
      deleted: 1200,
      links_cleared: 3,
    })
    expect(h.removeCalls.map((c) => [c.bucket, c.names.length])).toEqual([
      ['chat-media', 500],
      ['chat-media', 500],
      ['chat-media', 200],
    ])
    expect(called('clear_missing_chat_image_links')).toEqual([
      { name: 'clear_missing_chat_image_links', args: { p_before: '2026-12-18T01:00:00.000Z' } },
    ])
  })

  it('reports a failed listing and deletes nothing', async () => {
    h.listError = { message: 'function missing' }
    expect((await POST(request('POST'))).status).toBe(500)
    expect(h.removeCalls).toHaveLength(0)
  })

  it('stops instead of looping when storage removes nothing', async () => {
    h.stored = images(2)
    h.removesNothing = true
    expect((await POST(request('POST'))).status).toBe(500)
    expect(h.removeCalls).toHaveLength(1)
  })

  it('keeps the links when storage fails', async () => {
    h.stored = images(2)
    h.removeError = { message: 'storage down' }
    expect((await POST(request('POST'))).status).toBe(500)
    expect(called('clear_missing_chat_image_links')).toHaveLength(0)
  })
})
