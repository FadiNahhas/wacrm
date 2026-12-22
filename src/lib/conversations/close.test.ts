import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { closeSettledChat, type ClosingReason } from './close'

type Row = Record<string, unknown>
let tables: Record<string, Row[]>
let failing: string | null

const db = {
  from: (table: string) => {
    const filters: ((row: Row) => boolean)[] = []
    let patch: Row | null = null
    let newestFirst = false
    let max = Infinity
    const add = (test: (row: Row) => boolean) => (filters.push(test), chain)
    const chain = {
      select: () => chain,
      update: (value: Row) => ((patch = value), chain),
      eq: (c: string, v: unknown) => add((r) => r[c] === v),
      neq: (c: string, v: unknown) => add((r) => r[c] !== v),
      in: (c: string, v: unknown[]) => add((r) => v.includes(r[c])),
      lte: (c: string, v: string) => add((r) => r[c] != null && String(r[c]) <= v),
      gt: (c: string, v: string) => add((r) => String(r[c]) > v),
      not: (c: string) => add((r) => r[c] != null),
      order: () => ((newestFirst = true), chain),
      limit: (n: number) => ((max = n), chain),
      then: (resolve: (value: unknown) => unknown) => {
        if (failing === table) return resolve({ data: null, error: { message: 'down' } })
        const found = tables[table].filter((row) => filters.every((test) => test(row)))
        if (patch) found.forEach((row) => Object.assign(row, patch))
        if (newestFirst) found.sort((a, b) => (String(a.created_at) < String(b.created_at) ? 1 : -1))
        return resolve({ data: found.slice(0, max), error: null })
      },
    }
    return chain
  },
} as unknown as SupabaseClient

const at = (minute: number) => new Date(Date.UTC(2026, 11, 22, 10, minute)).toISOString()
const base = { account_id: 'acc-1', conversation_id: 'conv-1' }
const say = (sender_type: string, minute: number, over: Row = {}) =>
  tables.messages.push({ ...base, sender_type, content_type: 'text', status: 'delivered', created_at: at(minute), ...over })
const asked = (alert_reason: string, minute: number, over: Row = {}) =>
  tables.support_bot_replies.push({ ...base, mode: 'live', choice: 'other', alert_reason, created_at: at(minute), ...over })
const keyRequest = (activation_key: string, status: string, minute: number) =>
  tables.key_release_requests.push({ ...base, activation_key, status, created_at: at(minute) })

const close = (because: ClosingReason, over: { seenUntil?: string; keys?: string[] } = {}) =>
  closeSettledChat(db, { accountId: 'acc-1', conversationId: 'conv-1', seenUntil: at(30), because, ...over })
const status = () => tables.conversations[0].status

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at(31)) })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  failing = null
  tables = {
    conversations: [{ id: 'conv-1', account_id: 'acc-1', status: 'open', last_inbound_at: at(30) }],
    messages: [],
    support_bot_replies: [],
    key_release_requests: [],
  }
  say('customer', 30)
})

describe('closeSettledChat', () => {
  it.each(['key_released', 'thanks', 'solved'] as const)('closes the chat after %s', async (because) => {
    expect(await close(because)).toBe(true)
    expect(status()).toBe('closed')
  })

  it.each(['key_released', 'thanks', 'solved'] as const)('stays open after %s when the customer wrote again', async (because) => {
    tables.conversations[0].last_inbound_at = at(31)
    expect(await close(because)).toBe(false)
    expect(status()).toBe('open')
  })

  it('never touches another account', async () => {
    tables.conversations[0].account_id = 'acc-2'
    expect(await close('solved')).toBe(false)
    expect(status()).toBe('open')
  })

  it('stays open while the customer waits for the team about something else', async () => {
    asked('wants_person', 10)
    expect(await close('thanks')).toBe(false)
    expect(await close('key_released')).toBe(false)
    expect(status()).toBe('open')
  })

  it('closes once the team has replied to that', async () => {
    asked('wants_person', 10)
    say('agent', 20)
    expect(await close('thanks')).toBe(true)
  })

  it('does not count a reply that failed to send', async () => {
    asked('wants_person', 10)
    say('agent', 20, { status: 'failed' })
    expect(await close('thanks')).toBe(false)
  })

  it('closes when the customer says it works, whoever was asked', async () => {
    asked('wants_person', 10)
    keyRequest('ABC123', 'pending', 10)
    expect(await close('solved')).toBe(true)
  })

  it('forgets requests from before "it works now"', async () => {
    asked('unsure', 10)
    asked('solved', 12, { choice: 'solved' })
    expect(await close('thanks')).toBe(true)
  })

  it('a released key settles what the team was asked about activation', async () => {
    asked('key_release', 10, { choice: 'activation' })
    asked('still_stuck', 11, { choice: 'activation' })
    asked('key_photo', 12, { choice: null })
    expect(await close('thanks')).toBe(false)
    expect(await close('key_released', { keys: ['ABC123'] })).toBe(true)
  })

  it('stays open while another key waits for a decision', async () => {
    keyRequest('ABC123', 'pending', 10)
    keyRequest('XYZ789', 'pending', 11)
    expect(await close('thanks')).toBe(false)
    expect(await close('key_released', { keys: ['ABC123'] })).toBe(false)
  })

  it('ignores other requests for the released key, and decided ones', async () => {
    keyRequest('ABC123', 'pending', 10)
    keyRequest('XYZ789', 'dismissed', 11)
    expect(await close('key_released', { keys: ['ABC123'] })).toBe(true)
  })

  it('does not bury a photo nobody has answered', async () => {
    say('customer', 28, { content_type: 'image' })
    expect(await close('thanks')).toBe(false)
    say('agent', 29)
    expect(await close('thanks')).toBe(true)
  })

  it.each(['messages', 'support_bot_replies', 'key_release_requests', 'conversations'])('stays open and does not throw when %s cannot be read', async (table) => {
    failing = table
    expect(await close('thanks')).toBe(false)
    expect(status()).toBe('open')
  })
})
