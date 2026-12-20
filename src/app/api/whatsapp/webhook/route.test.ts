import { describe, it, expect, vi, beforeEach } from 'vitest'

// Shared, hoisted state the module mocks close over. Reset per test.
const h = vi.hoisted(() => ({
  runAutomationsForTrigger: vi.fn(),
  resumeAwaitingReply: vi.fn(),
  dispatchInboundToFlows: vi.fn(),
  dispatchInboundToAiReply: vi.fn(),
  handleInboundKeyRequest: vi.fn(),
  handleSupportMessage: vi.fn(),
  previewSupportMessage: vi.fn(),
  dispatchWebhookEvent: vi.fn(),
  applyMessageStatus: vi.fn(),
  state: {
    // Result the message upsert's .select() resolves to. A genuine insert
    // returns the row; a replayed delivery conflicts and returns [].
    messageUpsertResult: [{ id: 'msg-1' }] as { id: string }[],
    firstInboundUnclaimed: true,
    firstInboundClaims: 0,
    /** Row `lookupInternalIdByMetaId` resolves for a `context.id`. */
    replyContextParent: null as { id: string } | null,
    conversation: { id: 'conv-1', unread_count: 0, account_id: 'acc-1' } as {
      id: string
      unread_count: number
      account_id: string
    } | null,
    upsertCalls: [] as { row: Record<string, unknown>; options: unknown }[],
    rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
    afterCallbacks: [] as (() => Promise<void> | void)[],
    automationStarted: 0,
    automationCompleted: 0,
    /** whatsapp_config.mirror_inbound_media for the matched row (#466). */
    mirrorInboundMedia: true as boolean | undefined,
    /** Objects the inbound-media mirror pushed into chat-media. */
    storageUploads: [] as {
      bucket: string
      path: string
      options: { contentType?: string }
    }[],
    /** Error the next storage upload resolves with, if any. */
    storageUploadError: null as { message: string } | null,
    /** Row `findContactByWaUserId` resolves for a BSUID lookup (#519). */
    contactByWaUserId: null as Record<string, unknown> | null,
    /** Rows inserted into `contacts`. */
    contactInserts: [] as Record<string, unknown>[],
    /** Patches applied to an existing `contacts` row. */
    contactUpdates: [] as Record<string, unknown>[],
    whatsappConfigLookups: [] as { columns: string; value: unknown }[],
    configRegisteredAt: '2026-01-01T00:00:00.000Z' as string | null,
    configUpdates: [] as { patch: Record<string, unknown>; filters: [string, string, unknown][] }[],
    /** broadcast_recipients row the status webhook targets. */
    broadcastRecipient: null as { id: string; status: string } | null,
    /** Patches applied to that broadcast_recipients row. */
    recipientUpdates: [] as Record<string, unknown>[],
    /** Errors the next calls resolve with, keyed by step. Consumed in order. */
    dbErrors: {} as Record<string, ({ code?: string; message: string } | null)[]>,
    /** Patches applied to a stored message, with the row id. */
    messageUpdates: [] as { patch: Record<string, unknown>; id: unknown }[],
    /** Holds every whatsapp_config lookup open until it settles. */
    configGate: null as Promise<void> | null,
    reactionUpserts: [] as Record<string, unknown>[],
  },
}))

function nextDbError(step: string) {
  return h.state.dbErrors[step]?.shift() ?? null
}

vi.mock('next/server', () => ({
  after: (cb: () => Promise<void> | void) => {
    h.state.afterCallbacks.push(cb)
  },
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, init }),
  },
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from(table: string) {
      switch (table) {
        case 'whatsapp_config':
          return {
            select: (columns: string) => ({
              eq: async (_column: string, value: unknown) => {
                h.state.whatsappConfigLookups.push({ columns, value })
                if (h.state.configGate) await h.state.configGate
                const error = nextDbError('config')
                if (error) return { data: null, error }
                return {
                  data: [
                    {
                      id: 'cfg-1',
                      account_id: 'acc-1',
                      user_id: 'user-1',
                      access_token: 'enc',
                      registered_at: h.state.configRegisteredAt,
                      mirror_inbound_media: h.state.mirrorInboundMedia,
                    },
                  ],
                  error: null,
                }
              },
            }),
            update: (patch: Record<string, unknown>) => {
              const filters: [string, string, unknown][] = []
              h.state.configUpdates.push({ patch, filters })
              const chain = {
                eq: (column: string, value: unknown) => (filters.push(['eq', column, value]), chain),
                is: (column: string, value: unknown) => (filters.push(['is', column, value]), chain),
                then: (resolve: (r: { error: null }) => unknown) => resolve({ error: null }),
              }
              return chain
            },
          }
        case 'conversations':
          // findOrCreateConversation: select().eq().eq().order().limit()
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () => {
                      const error = nextDbError('conversation')
                      return Promise.resolve({
                        data: error ? null : h.state.conversation ? [h.state.conversation] : [],
                        error,
                      })
                    },
                  }),
                }),
              }),
            }),
            insert: () => ({
              select: () => ({
                single: () =>
                  Promise.resolve({
                    data: { id: 'conv-new', unread_count: 0, account_id: 'acc-1' },
                    error: null,
                  }),
              }),
            }),
            update: () => ({
              eq: () => ({
                is: () => ({
                  select: () => {
                    h.state.firstInboundClaims++
                    const won = h.state.firstInboundUnclaimed
                    h.state.firstInboundUnclaimed = false
                    return Promise.resolve({
                      data: won ? [{ id: 'conv-1' }] : [],
                      error: null,
                    })
                  },
                }),
              }),
            }),
          }
        case 'broadcast_recipients':
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () =>
                      Promise.resolve({ data: [], error: null }),
                  }),
                  then: (resolve: (r: unknown) => unknown) =>
                    resolve({
                      data: h.state.broadcastRecipient
                        ? [{ id: h.state.broadcastRecipient.id }]
                        : [],
                      error: null,
                    }),
                }),
              }),
            }),
            update: (patch: Record<string, unknown>) => ({
              in: () => ({
                in: (_column: string, allowed: string[]) => ({
                  select: () => {
                    const row = h.state.broadcastRecipient
                    const matches = !!row && allowed.includes(row.status)
                    if (matches) h.state.recipientUpdates.push(patch)
                    return Promise.resolve({
                      data: matches ? [{ id: row!.id }] : [],
                      error: null,
                    })
                  },
                }),
              }),
            }),
          }
        case 'contacts':
          // Three chains land here, all from findOrCreateContact:
          //   findContactByWaUserId: select('*').eq().eq().maybeSingle()
          //   identity backfill:     update().eq().select().maybeSingle()
          //   create:                insert().select().single()
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: () =>
                    Promise.resolve({
                      data: h.state.contactByWaUserId,
                      error: null,
                    }),
                }),
              }),
            }),
            update: (patch: Record<string, unknown>) => {
              h.state.contactUpdates.push(patch)
              return {
                eq: () => ({
                  select: () => ({
                    maybeSingle: () =>
                      Promise.resolve({ data: null, error: null }),
                  }),
                  is: () => ({
                    select: () =>
                      Promise.resolve({ data: [{ id: 'contact-1' }], error: null }),
                  }),
                }),
              }
            },
            insert: (row: Record<string, unknown>) => {
              h.state.contactInserts.push(row)
              const error = nextDbError('createContact')
              return {
                select: () => ({
                  single: () =>
                    Promise.resolve({
                      data: error ? null : { id: 'contact-new', ...row },
                      error,
                    }),
                }),
              }
            },
          }
        case 'messages':
          return {
            // lookupInternalIdByMetaId: select('id').eq().eq().maybeSingle()
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: () =>
                    Promise.resolve({
                      data: h.state.replyContextParent,
                      error: null,
                    }),
                }),
              }),
            }),
            // Idempotent insert: upsert(...).select('id')
            upsert: (row: Record<string, unknown>, options: unknown) => {
              h.state.upsertCalls.push({ row, options })
              const error = nextDbError('message')
              return {
                select: () =>
                  Promise.resolve({
                    data: error ? null : h.state.messageUpsertResult,
                    error,
                  }),
              }
            },
            // mirrorMessageMedia: update({ media_url }).eq('id', …)
            update: (patch: Record<string, unknown>) => ({
              eq: (_column: string, id: unknown) => {
                h.state.messageUpdates.push({ patch, id })
                return Promise.resolve({ error: null })
              },
            }),
          }
        case 'message_reactions':
          return {
            upsert: (row: Record<string, unknown>) => {
              h.state.reactionUpserts.push(row)
              return Promise.resolve({ error: nextDbError('reaction') })
            },
          }
        default:
          throw new Error(`unexpected table: ${table}`)
      }
    },
    rpc: (name: string, args: Record<string, unknown>) => {
      h.state.rpcCalls.push({ name, args })
      return Promise.resolve({ data: null, error: null })
    },
    // Service-role Storage, used by the inbound-media mirror (#466).
    storage: {
      from(bucket: string) {
        return {
          upload: (
            path: string,
            _body: unknown,
            options: { contentType?: string },
          ) => {
            h.state.storageUploads.push({ bucket, path, options })
            return Promise.resolve({ error: h.state.storageUploadError })
          },
        }
      },
    },
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: () => 'plain-token',
  encrypt: (v: string) => v,
  isLegacyFormat: () => false,
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  getMediaUrl: vi.fn(),
  downloadMedia: vi.fn(),
}))
vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: vi.fn(async () => ({
    id: 'contact-1',
    name: 'Ada',
    phone: '15551230000',
  })),
  isUniqueViolation: () => false,
}))

vi.mock('@/lib/whatsapp/webhook-signature', () => ({
  verifyMetaWebhookSignature: () => ({ secret: 'app-secret', hasOtherApps: false }),
}))
vi.mock('@/lib/whatsapp/template-webhook', () => ({
  isTemplateWebhookField: (field: string) =>
    field.startsWith('message_template_'),
  handleTemplateWebhookChange: vi.fn(),
}))
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: h.runAutomationsForTrigger,
  resumeAwaitingReply: h.resumeAwaitingReply,
}))
vi.mock('@/lib/flows/engine', () => ({
  dispatchInboundToFlows: h.dispatchInboundToFlows,
}))
vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: h.dispatchInboundToAiReply,
}))
vi.mock('@/lib/key-release/bot', () => ({
  handleInboundKeyRequest: h.handleInboundKeyRequest,
}))
vi.mock('@/lib/support-bot/bot', () => ({
  handleSupportMessage: h.handleSupportMessage,
  previewSupportMessage: h.previewSupportMessage,
}))
vi.mock('@/lib/webhooks/deliver', () => ({
  dispatchWebhookEvent: h.dispatchWebhookEvent,
}))
vi.mock('@/lib/whatsapp/message-status-sync', () => ({
  applyMessageStatus: h.applyMessageStatus,
}))

import { POST } from './route'
import { getMediaUrl, downloadMedia } from '@/lib/whatsapp/meta-api'
import { findExistingContact } from '@/lib/contacts/dedupe'
import { handleTemplateWebhookChange } from '@/lib/whatsapp/template-webhook'
import { MAX_WEBHOOK_BODY_BYTES } from '@/lib/whatsapp/webhook-body'

const mockGetMediaUrl = vi.mocked(getMediaUrl)
const mockDownloadMedia = vi.mocked(downloadMedia)
const mockFindExistingContact = vi.mocked(findExistingContact)

const TEXT_MESSAGE = {
  id: 'wamid.TEST1',
  from: '15551230000',
  timestamp: '1700000000',
  type: 'text',
  text: { body: 'hello' },
}

const LEGACY_CONTACTS = [{ wa_id: '15551230000', profile: { name: 'Ada' } }]

function signedPost(body: BodyInit) {
  return new Request('http://localhost/api/whatsapp/webhook', {
    method: 'POST',
    headers: { 'x-hub-signature-256': 'sha256=stub' },
    body,
  })
}

function inboundRequest(
  message: Record<string, unknown> = TEXT_MESSAGE,
  contacts: Record<string, unknown>[] = LEGACY_CONTACTS,
) {
  const body = {
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: 'pn-1' },
              contacts,
              messages: [message],
            },
          },
        ],
      },
    ],
  }
  return signedPost(JSON.stringify(body))
}

async function runWebhook(
  message?: Record<string, unknown>,
  contacts?: Record<string, unknown>[],
) {
  const res = await POST(inboundRequest(message, contacts))
  // Drain the after() callback exactly as the runtime would.
  for (const cb of h.state.afterCallbacks) await cb()
  return res
}

/** A message-status webhook (sent / delivered / read / failed). */
async function runStatusWebhook(status: Record<string, unknown>) {
  const body = {
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: 'pn-1' },
              statuses: [status],
            },
          },
        ],
      },
    ],
  }
  const res = await POST(signedPost(JSON.stringify(body)))
  for (const cb of h.state.afterCallbacks) await cb()
  return res
}

beforeEach(() => {
  vi.clearAllMocks()
  h.state.messageUpsertResult = [{ id: 'msg-1' }]
  h.state.firstInboundUnclaimed = true
  h.state.firstInboundClaims = 0
  h.state.replyContextParent = null
  h.state.conversation = { id: 'conv-1', unread_count: 0, account_id: 'acc-1' }
  h.state.upsertCalls = []
  h.state.rpcCalls = []
  h.state.afterCallbacks = []
  h.state.automationStarted = 0
  h.state.automationCompleted = 0
  h.state.mirrorInboundMedia = true
  h.state.storageUploads = []
  h.state.storageUploadError = null
  h.state.contactByWaUserId = null
  h.state.contactInserts = []
  h.state.contactUpdates = []
  h.state.whatsappConfigLookups = []
  h.state.configRegisteredAt = '2026-01-01T00:00:00.000Z'
  h.state.configUpdates = []
  h.state.broadcastRecipient = null
  h.state.recipientUpdates = []
  h.state.dbErrors = {}
  h.state.messageUpdates = []
  h.state.configGate = null
  h.state.reactionUpserts = []
  mockFindExistingContact.mockResolvedValue({
    id: 'contact-1',
    name: 'Ada',
    wa_profile_name: 'Ada',
    phone: '15551230000',
  })
  mockGetMediaUrl.mockResolvedValue({
    url: 'https://lookaside.fbsbx.com/whatsapp/abc',
    mimeType: 'image/jpeg',
    fileSize: 2048,
  })
  mockDownloadMedia.mockResolvedValue({
    buffer: Buffer.alloc(2048),
    contentType: 'image/jpeg',
  })
  h.dispatchInboundToFlows.mockResolvedValue({ consumed: false })
  h.resumeAwaitingReply.mockResolvedValue(false)
  h.handleInboundKeyRequest.mockResolvedValue('none')
  h.handleSupportMessage.mockResolvedValue({ handled: false, welcomeOwed: false })
  h.previewSupportMessage.mockResolvedValue(undefined)
  h.dispatchInboundToAiReply.mockResolvedValue(undefined)
  h.dispatchWebhookEvent.mockResolvedValue(undefined)
  h.applyMessageStatus.mockResolvedValue([])
  h.runAutomationsForTrigger.mockImplementation(() => {
    h.state.automationStarted++
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        h.state.automationCompleted++
        resolve()
      }, 0)
    })
  })
})

describe('inbound webhook: idempotent insert (#367)', () => {
  it('a genuine first delivery persists once and fans out downstream', async () => {
    await runWebhook()

    // Inserted via upsert with the (conversation_id, message_id) conflict
    // target — not a bare insert.
    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].options).toMatchObject({
      onConflict: 'conversation_id,message_id',
      ignoreDuplicates: true,
    })
    // Downstream side effects ran exactly once.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1)
    expect(h.dispatchWebhookEvent).toHaveBeenCalledTimes(1)
  })

  it('a replayed delivery is a no-op: no unread bump, no fan-out', async () => {
    // Upsert hits the unique index and returns no row.
    h.state.messageUpsertResult = []

    await runWebhook()

    expect(h.state.upsertCalls).toHaveLength(1)
    // None of the downstream side effects fire on a replay.
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
    expect(h.runAutomationsForTrigger).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    expect(h.dispatchWebhookEvent).not.toHaveBeenCalled()
  })
})

describe('inbound webhook: registration inferred from delivery (#775)', () => {
  it('marks a number registered when Meta delivers its first message and wacrm never registered it', async () => {
    h.state.configRegisteredAt = null

    await runWebhook()

    expect(h.state.configUpdates).toHaveLength(1)
    expect(h.state.configUpdates[0].patch).toMatchObject({
      status: 'connected',
      last_registration_error: null,
    })
    expect(typeof h.state.configUpdates[0].patch.registered_at).toBe('string')
    expect(h.state.configUpdates[0].filters).toEqual([
      ['eq', 'id', 'cfg-1'],
      ['is', 'registered_at', null],
    ])
    expect(h.state.upsertCalls).toHaveLength(1)
  })

  it('leaves an already registered number alone', async () => {
    await runWebhook()

    expect(h.state.configUpdates).toHaveLength(0)
  })
})

describe('inbound webhook: atomic unread bump (#369)', () => {
  it('increments unread through the DB-side RPC, not a read-modify-write', async () => {
    await runWebhook()

    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.state.rpcCalls[0]).toMatchObject({
      name: 'bump_conversation_on_inbound',
      args: { p_conversation_id: 'conv-1' },
    })
  })
})

describe('inbound webhook: template quick-reply buttons (#478)', () => {
  // A customer tapping a QUICK_REPLY button on a broadcast template.
  // `context.id` points at the template message we sent — which the
  // broadcast path never wrote to `messages`, so the parent lookup
  // legitimately misses and the reply is stored unquoted.
  const templateButtonTap = {
    id: 'wamid.BTN1',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'button',
    button: { text: 'Yes, interested', payload: 'YES_INTERESTED' },
    context: { id: 'wamid.BROADCAST1' },
  }

  it('stores the tap as an interactive reply, not an unsupported message', async () => {
    await runWebhook(templateButtonTap)

    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_type: 'interactive',
      content_text: 'Yes, interested',
      interactive_reply_id: 'YES_INTERESTED',
      reply_to_message_id: null,
    })
  })

  it('routes the tap to flows and fires the interactive_reply trigger', async () => {
    await runWebhook(templateButtonTap)

    expect(h.dispatchInboundToFlows).toHaveBeenCalledWith(
      expect.objectContaining({
        message: {
          kind: 'interactive_reply',
          reply_id: 'YES_INTERESTED',
          reply_title: 'Yes, interested',
          meta_message_id: 'wamid.BTN1',
        },
      }),
    )
    const triggers = h.runAutomationsForTrigger.mock.calls.map(
      (call) => (call[0] as { triggerType: string }).triggerType,
    )
    expect(triggers).toContain('interactive_reply')
    // The AI auto-reply must stay out of it — a button tap is not a
    // free-text question.
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it('falls back to the label when the template button carries no payload', async () => {
    await runWebhook({
      ...templateButtonTap,
      button: { text: 'Track my order' },
    })

    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_type: 'interactive',
      content_text: 'Track my order',
      interactive_reply_id: 'Track my order',
    })
  })
})

describe('inbound webhook: unsupported messages keep Meta’s reason', () => {
  // Meta sends `type: 'unsupported'` with no content and an `errors[0]`
  // saying why — the only account of what the customer sent, since there
  // is no endpoint to fetch the original afterwards.
  const unsupported = {
    id: 'wamid.UNSUP1',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'unsupported',
    errors: [
      {
        code: 131051,
        title: 'Unsupported message type',
        message: 'Message type is not currently supported.',
        error_data: { details: 'Message type is not currently supported.' },
      },
    ],
  }

  it('stores the reason in the text and in the error columns', async () => {
    await runWebhook(unsupported)

    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_text:
        '[Unsupported message type: unsupported — Message type is not currently supported.]',
      error_code: 131051,
      error_title: 'Unsupported message type',
      error_details: 'Message type is not currently supported.',
      // Inbound rows stay 'delivered' so the thread's delivery-failure
      // banner — which gates on status 'failed' — is not triggered.
      status: 'delivered',
    })
  })

  it('falls back to the bare placeholder when Meta sends no errors', async () => {
    await runWebhook({ ...unsupported, errors: undefined })

    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_text: '[Unsupported message type: unsupported]',
      error_code: null,
      error_title: null,
      error_details: null,
    })
  })

  it('leaves the error columns null for an ordinary text message', async () => {
    await runWebhook()

    expect(h.state.upsertCalls[0].row).toMatchObject({
      error_code: null,
      error_title: null,
      error_details: null,
    })
  })
})

describe('inbound webhook: inbound media is mirrored (#466)', () => {
  const IMAGE_MESSAGE = {
    id: 'wamid.IMG1',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'image',
    image: { id: '1234567890123456', mime_type: 'image/jpeg', caption: 'hi' },
  }

  it('stores a durable bucket URL instead of the expiring proxy path', async () => {
    await runWebhook(IMAGE_MESSAGE)

    expect(h.state.storageUploads).toHaveLength(1)
    expect(h.state.storageUploads[0].bucket).toBe('chat-media')
    expect(h.state.storageUploads[0].path).toBe(
      'account-acc-1/inbound/1234567890123456-image-1700000000.jpg',
    )
    // Saved straight away, pointing at Meta…
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/1234567890123456',
      // Meta's MIME type used to be discarded outright (`void mediaType`).
      media_type: 'image/jpeg',
    })
    // …then pointed at our own copy.
    expect(h.state.messageUpdates).toEqual([
      {
        id: 'msg-1',
        patch: {
          media_url:
            '/api/media/chat-media/account-acc-1/inbound/1234567890123456-image-1700000000.jpg',
        },
      },
    ])
  })

  it('falls back to the proxy URL when the upload is refused', async () => {
    h.state.storageUploadError = { message: 'mime type not supported' }

    await runWebhook(IMAGE_MESSAGE)

    // The message still lands, and it still lands with a usable URL —
    // the mirror failing must never cost us the message.
    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/1234567890123456',
      media_type: 'image/jpeg',
    })
  })

  it('falls back to the proxy URL when the download from Meta throws', async () => {
    mockDownloadMedia.mockRejectedValueOnce(new Error('Media download failed: 404'))

    await runWebhook(IMAGE_MESSAGE)

    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/1234567890123456',
    })
  })

  it('skips media larger than the bucket accepts, without downloading it', async () => {
    mockGetMediaUrl.mockResolvedValue({
      url: 'https://lookaside.fbsbx.com/whatsapp/big',
      mimeType: 'application/pdf',
      fileSize: 40 * 1024 * 1024,
    })

    await runWebhook({
      id: 'wamid.DOC1',
      from: '15551230000',
      timestamp: '1700000000',
      type: 'document',
      document: {
        id: '999',
        mime_type: 'application/pdf',
        filename: 'huge.pdf',
      },
    })

    expect(mockDownloadMedia).not.toHaveBeenCalled()
    expect(h.state.storageUploads).toHaveLength(0)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/999',
      media_type: 'application/pdf',
    })
  })

  it("names the object after a document's own filename", async () => {
    mockGetMediaUrl.mockResolvedValue({
      url: 'https://lookaside.fbsbx.com/whatsapp/doc',
      mimeType: 'application/pdf',
      fileSize: 4096,
    })
    mockDownloadMedia.mockResolvedValue({
      buffer: Buffer.alloc(4096),
      contentType: 'application/pdf',
    })

    await runWebhook({
      id: 'wamid.DOC2',
      from: '15551230000',
      timestamp: '1700000000',
      type: 'document',
      document: {
        id: '1234567890123456',
        mime_type: 'application/pdf',
        filename: 'invoice.pdf',
        caption: 'have a look',
      },
    })

    expect(h.state.storageUploads[0].path).toBe(
      'account-acc-1/inbound/1234567890123456-invoice.pdf',
    )
  })

  it('does not mirror when the account has opted out', async () => {
    h.state.mirrorInboundMedia = false

    await runWebhook(IMAGE_MESSAGE)

    expect(mockDownloadMedia).not.toHaveBeenCalled()
    expect(h.state.storageUploads).toHaveLength(0)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/1234567890123456',
      // Still recorded — the MIME type costs nothing and makes the
      // download name right even for proxied media.
      media_type: 'image/jpeg',
    })
  })

  it('mirrors when the column is absent, e.g. a row read before migration 039', async () => {
    h.state.mirrorInboundMedia = undefined

    await runWebhook(IMAGE_MESSAGE)

    expect(h.state.storageUploads).toHaveLength(1)
  })

  it('leaves text messages alone', async () => {
    await runWebhook()

    expect(mockGetMediaUrl).not.toHaveBeenCalled()
    expect(h.state.storageUploads).toHaveLength(0)
    expect(h.state.upsertCalls[0].row).toMatchObject({ media_type: null })
  })
})

describe('inbound webhook: after() awaits automations (#368)', () => {
  it('every triggered automation settles before the after() callback resolves', async () => {
    await runWebhook()

    // first_inbound_message + new_message_received + keyword_match.
    expect(h.state.automationStarted).toBe(3)
    // If the dispatches were fire-and-forget, completed would still be 0
    // here — the callback would have resolved before the timers fired.
    expect(h.state.automationCompleted).toBe(3)
  })

  it('offers returning text to configured reply automations without losing the plain-text flow', async () => {
    h.state.firstInboundUnclaimed = false
    await runWebhook({
      ...TEXT_MESSAGE,
      text: { body: 'مرحبًا، لا أستطيع نقل كتابي. مفتاح التفعيل: TEST01' },
    })

    const calls = h.runAutomationsForTrigger.mock.calls.map((call) => call[0])
    expect(calls.map((call: { triggerType: string }) => call.triggerType)).toContain('interactive_reply')
    expect(calls.find((call: { triggerType: string }) => call.triggerType === 'interactive_reply')).toMatchObject({
      context: {
        is_first_inbound_message: false,
        interactive_reply_id: undefined,
      },
    })
    expect(h.dispatchInboundToFlows).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.objectContaining({ kind: 'text' }),
    }))
  })
})

describe('inbound webhook: key-release bot', () => {
  const KEY_MESSAGE = { ...TEXT_MESSAGE, text: { body: 'مفتاح التفعيل: TEST01' } }
  const triggers = () =>
    h.runAutomationsForTrigger.mock.calls.map((call) => (call[0] as { triggerType: string }).triggerType)

  it('gives the bot the stored message and the time the customer sent it', async () => {
    await runWebhook(KEY_MESSAGE)

    expect(h.handleInboundKeyRequest).toHaveBeenCalledTimes(1)
    expect(h.handleInboundKeyRequest.mock.calls[0][0]).toMatchObject({
      accountId: 'acc-1',
      conversationId: 'conv-1',
      contactId: 'contact-1',
      messageId: 'msg-1',
      text: 'مفتاح التفعيل: TEST01',
    })
    const { receivedAt } = h.handleInboundKeyRequest.mock.calls[0][0] as { receivedAt: string | Date }
    expect(new Date(receivedAt).getTime()).toBe(1700000000 * 1000)
  })

  it('sends no second answer once the bot has settled the request', async () => {
    h.handleInboundKeyRequest.mockResolvedValue('settled')
    await runWebhook(KEY_MESSAGE)

    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    for (const trigger of ['first_inbound_message', 'new_message_received', 'keyword_match', 'interactive_reply']) {
      expect(triggers()).not.toContain(trigger)
    }
  })

  it.each(['none', 'needs_staff'])('changes nothing when the bot answers %s', async (result) => {
    h.handleInboundKeyRequest.mockResolvedValue(result)
    await runWebhook(KEY_MESSAGE)

    expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1)
    expect(triggers()).toEqual(expect.arrayContaining(['first_inbound_message', 'keyword_match']))
  })

  it('never sees a replayed delivery or a button tap', async () => {
    h.state.messageUpsertResult = []
    await runWebhook(KEY_MESSAGE)
    h.state.messageUpsertResult = [{ id: 'msg-1' }]
    h.state.afterCallbacks = []
    await runWebhook({
      ...TEXT_MESSAGE,
      type: 'interactive',
      text: undefined,
      interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'مفتاح التفعيل: TEST01' } },
    })

    expect(h.handleInboundKeyRequest).not.toHaveBeenCalled()
  })
})

describe('inbound webhook: support bot', () => {
  const CONTENT_TRIGGERS = ['first_inbound_message', 'new_message_received', 'keyword_match', 'interactive_reply']
  const triggers = () =>
    h.runAutomationsForTrigger.mock.calls.map((call) => (call[0] as { triggerType: string }).triggerType)

  it('gets the message with what the key-release bot decided', async () => {
    h.handleInboundKeyRequest.mockResolvedValue('needs_staff')
    await runWebhook()

    expect(h.handleSupportMessage).toHaveBeenCalledTimes(1)
    expect(h.handleSupportMessage.mock.calls[0][0]).toMatchObject({
      accountId: 'acc-1',
      conversationId: 'conv-1',
      contactId: 'contact-1',
      messageId: 'msg-1',
      messageType: 'text',
      interactiveReplyId: null,
      keyResult: 'needs_staff',
    })
  })

  it('keeps flows, content automations and the AI auto-reply quiet once it handled a message', async () => {
    h.handleSupportMessage.mockResolvedValue({ handled: true, welcomeOwed: false })
    await runWebhook()

    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
    expect(h.resumeAwaitingReply).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    for (const trigger of CONTENT_TRIGGERS) expect(triggers()).not.toContain(trigger)
    expect(h.dispatchWebhookEvent).toHaveBeenCalledWith(
      expect.anything(), 'acc-1', 'message.received', expect.anything(),
    )
  })

  it('is not asked when the key-release bot settled the message', async () => {
    h.handleInboundKeyRequest.mockResolvedValue('settled')
    await runWebhook()
    expect(h.handleSupportMessage).not.toHaveBeenCalled()
  })

  it('sends the welcome that an earlier message of the burst missed, once', async () => {
    h.state.firstInboundUnclaimed = false
    h.handleSupportMessage.mockResolvedValue({ handled: false, welcomeOwed: true })
    await runWebhook()
    expect(triggers().filter((trigger) => trigger === 'first_inbound_message')).toHaveLength(1)
  })

  it('previews only after the customer got what they get today', async () => {
    h.previewSupportMessage.mockImplementation(async () => {
      expect(triggers()).toContain('keyword_match')
      expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1)
      expect(h.dispatchWebhookEvent).toHaveBeenCalled()
    })
    await runWebhook()
    expect(h.previewSupportMessage).toHaveBeenCalledTimes(1)
    expect(h.previewSupportMessage.mock.calls[0][0]).toEqual(h.handleSupportMessage.mock.calls[0][0])
  })

  it('previews only after every other message of the delivery', async () => {
    const order: string[] = []
    h.dispatchWebhookEvent.mockImplementation(async (_db, _account, event) => {
      if (event === 'message.received') order.push('answered')
    })
    h.previewSupportMessage.mockImplementation(async () => void order.push('previewed'))
    await POST(
      signedPost(
        JSON.stringify({
          entry: [
            {
              changes: ['wamid.A', 'wamid.B'].map((id) => ({
                field: 'messages',
                value: {
                  metadata: { phone_number_id: 'pn-1' },
                  contacts: LEGACY_CONTACTS,
                  messages: [{ ...TEXT_MESSAGE, id }],
                },
              })),
            },
          ],
        }),
      ),
    )
    for (const callback of h.state.afterCallbacks) await callback()
    expect(order).toEqual(['answered', 'answered', 'previewed', 'previewed'])
  })
})

// ============================================================
// The pushname must never overwrite an operator-entered name.
//
// `contacts.name` holds names maintained externally by operators. The
// webhook used to mirror Meta's `profile.name` into it on every inbound
// message, so a contact messaging us silently destroyed the real name.
// The pushname now lands in `wa_profile_name` instead.
// ============================================================
describe('inbound webhook: WhatsApp pushname vs operator-owned name', () => {
  function inboundFrom(profileName: string) {
    const body = {
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn-1' },
                contacts: [
                  { wa_id: '15551230000', profile: { name: profileName } },
                ],
                messages: [TEXT_MESSAGE],
              },
            },
          ],
        },
      ],
    }
    return signedPost(JSON.stringify(body))
  }

  async function inboundWithPushname(profileName: string) {
    await POST(inboundFrom(profileName))
    for (const cb of h.state.afterCallbacks) await cb()
  }

  it('never writes the pushname to `name` when the contact already has one', async () => {
    mockFindExistingContact.mockResolvedValue({
      id: 'contact-1',
      name: 'מנהלת בית הספר',
      wa_profile_name: null,
      phone: '15551230000',
    })

    await inboundWithPushname('Ada 🌸')

    // Exactly one patch, and it touches wa_profile_name only.
    expect(h.state.contactUpdates).toHaveLength(1)
    expect(h.state.contactUpdates[0]).toMatchObject({
      wa_profile_name: 'Ada 🌸',
    })
    expect(h.state.contactUpdates[0]).not.toHaveProperty('name')
  })

  it('does not touch the row at all when the pushname is unchanged', async () => {
    mockFindExistingContact.mockResolvedValue({
      id: 'contact-1',
      name: 'מנהלת בית הספר',
      wa_profile_name: 'Ada',
      phone: '15551230000',
    })

    await inboundWithPushname('Ada')

    expect(h.state.contactUpdates).toHaveLength(0)
  })

  it('fills `name` only when the existing one is null or blank', async () => {
    for (const emptyish of [null, '', '   ']) {
      h.state.contactUpdates = []
      h.state.afterCallbacks = []
      mockFindExistingContact.mockResolvedValue({
        id: 'contact-1',
        name: emptyish,
        wa_profile_name: null,
        phone: '15551230000',
      })

      await inboundWithPushname('Ada')

      expect(h.state.contactUpdates[0]).toMatchObject({
        name: 'Ada',
        wa_profile_name: 'Ada',
      })
    }
  })

  it('creates an unknown number with a null `name` and the pushname parked in wa_profile_name', async () => {
    mockFindExistingContact.mockResolvedValue(null)

    await inboundWithPushname('Ada')

    expect(h.state.contactInserts).toHaveLength(1)
    expect(h.state.contactInserts[0]).toMatchObject({
      phone: '15551230000',
      name: null,
      wa_profile_name: 'Ada',
    })
  })

  it('creates a contact with no pushname without inventing a name', async () => {
    mockFindExistingContact.mockResolvedValue(null)

    await inboundWithPushname('')

    expect(h.state.contactInserts[0]).toMatchObject({
      name: null,
      wa_profile_name: null,
    })
  })
})

describe('inbound webhook: shared contact cards', () => {
  // Customers forward a colleague's number as a contact card rather than
  // typing it. Meta delivers the whole card inline, so the old `default`
  // branch was discarding data the webhook already had.
  const sharedContact = (contacts: unknown[]) => ({
    id: 'wamid.CONTACT1',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'contacts',
    contacts,
  })

  it('summarises a single shared contact instead of rejecting it', async () => {
    await runWebhook(
      sharedContact([
        {
          name: { formatted_name: 'Ahmad Saleh', first_name: 'Ahmad' },
          phones: [
            { phone: '+962 79 123 4567', wa_id: '962791234567', type: 'MOBILE' },
          ],
        },
      ]),
    )

    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_type: 'text',
      content_text: '[Contact] Ahmad Saleh - +962 79 123 4567',
    })
  })

  it('keeps every number on a card that carries more than one', async () => {
    await runWebhook(
      sharedContact([
        {
          name: { formatted_name: 'Ahmad Saleh' },
          phones: [
            { phone: '+962 79 123 4567', type: 'MOBILE' },
            { phone: '+962 6 555 0100', type: 'WORK' },
          ],
        },
      ]),
    )

    expect(h.state.upsertCalls[0].row.content_text).toBe(
      '[Contact] Ahmad Saleh - +962 79 123 4567 - +962 6 555 0100',
    )
  })

  it('gives each contact its own line when several are shared at once', async () => {
    await runWebhook(
      sharedContact([
        {
          name: { formatted_name: 'Ahmad Saleh' },
          phones: [{ phone: '+962 79 123 4567' }],
        },
        {
          name: { formatted_name: 'Lina Haddad' },
          phones: [{ phone: '+962 79 765 4321' }],
        },
      ]),
    )

    expect(h.state.upsertCalls[0].row.content_text).toBe(
      '[Contact] Ahmad Saleh - +962 79 123 4567\n' +
        '[Contact] Lina Haddad - +962 79 765 4321',
    )
  })

  it('includes the company and email when the card carries them', async () => {
    await runWebhook(
      sharedContact([
        {
          name: { formatted_name: 'Ahmad Saleh' },
          org: { company: 'Acme', title: 'Ops Lead' },
          phones: [{ phone: '+962 79 123 4567' }],
          emails: [{ email: 'ahmad@acme.com', type: 'WORK' }],
        },
      ]),
    )

    expect(h.state.upsertCalls[0].row.content_text).toBe(
      '[Contact] Ahmad Saleh - Acme - +962 79 123 4567 - ahmad@acme.com',
    )
  })

  it('falls back to the wa_id when the card has no display number', async () => {
    await runWebhook(
      sharedContact([
        {
          name: { first_name: 'Ahmad', last_name: 'Saleh' },
          phones: [{ wa_id: '962791234567' }],
        },
      ]),
    )

    expect(h.state.upsertCalls[0].row.content_text).toBe(
      '[Contact] Ahmad Saleh - 962791234567',
    )
  })

  it('still writes a legible bubble for a card with nothing usable on it', async () => {
    await runWebhook(sharedContact([{}]))

    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_type: 'text',
      content_text: '[Contact]',
    })
  })
})

// ============================================================
// Business-scoped user IDs (issue #519)
//
// Meta stopped sending the phone number for a customer who has adopted
// a WhatsApp username: `messages[].from` and `contacts[].wa_id` are
// both absent, and only `from_user_id` / `user_id` identify them.
//
// Before the fix, `normalizePhone(undefined)` gave '', which
// `findExistingContact` refuses to look up, so every such delivery
// inserted a NEW contact — and migration 022's unique index is partial
// (`WHERE phone_normalized <> ''`) so nothing stopped it. One contact
// and one conversation per inbound message.
// ============================================================

const USERNAME_ONLY_MESSAGE = {
  id: 'wamid.BSUID1',
  from_user_id: 'US.13491208655302741918',
  from_parent_user_id: 'US.ENT.11815799212886844830',
  timestamp: '1700000000',
  type: 'text',
  text: { body: 'does it come in another color?' },
}

const USERNAME_ONLY_CONTACTS = [
  {
    profile: { name: 'Sheena Nelson', username: 'realsheenanelson' },
    user_id: 'US.13491208655302741918',
    parent_user_id: 'US.ENT.11815799212886844830',
  },
]

describe('inbound webhook: business-scoped user IDs (#519)', () => {
  it('creates ONE contact keyed on the BSUID when Meta sends no phone', async () => {
    // Nothing on file under either key yet.
    h.state.contactByWaUserId = null
    mockFindExistingContact.mockResolvedValue(null)

    await runWebhook(USERNAME_ONLY_MESSAGE, USERNAME_ONLY_CONTACTS)

    expect(h.state.contactInserts).toHaveLength(1)
    expect(h.state.contactInserts[0]).toMatchObject({
      account_id: 'acc-1',
      phone: '',
      wa_user_id: 'US.13491208655302741918',
      wa_parent_user_id: 'US.ENT.11815799212886844830',
      wa_username: 'realsheenanelson',
      // Fork rule: the pushname is parked in wa_profile_name, never name.
      name: null,
      wa_profile_name: 'Sheena Nelson',
    })
    // The message still lands in the thread.
    expect(h.state.upsertCalls).toHaveLength(1)
  })

  it('never looks the sender up by phone when there is no phone', async () => {
    h.state.contactByWaUserId = null
    mockFindExistingContact.mockResolvedValue(null)

    await runWebhook(USERNAME_ONLY_MESSAGE, USERNAME_ONLY_CONTACTS)

    // The old code called this with '' and got null every time, which
    // is exactly how the duplicate contacts got created.
    expect(mockFindExistingContact).not.toHaveBeenCalled()
  })

  it('reuses the existing contact on the SECOND message from the same BSUID', async () => {
    // The row the first message created.
    h.state.contactByWaUserId = {
      id: 'contact-bsuid',
      name: 'Sheena Nelson',
      wa_profile_name: 'Sheena Nelson',
      phone: '',
      wa_user_id: 'US.13491208655302741918',
      wa_parent_user_id: 'US.ENT.11815799212886844830',
      wa_username: 'realsheenanelson',
    }
    mockFindExistingContact.mockResolvedValue(null)

    await runWebhook(
      { ...USERNAME_ONLY_MESSAGE, id: 'wamid.BSUID2' },
      USERNAME_ONLY_CONTACTS,
    )

    expect(h.state.contactInserts).toHaveLength(0)
    // Nothing about the identity changed, so no pointless UPDATE either.
    expect(h.state.contactUpdates).toHaveLength(0)
  })

  it('backfills the BSUID onto a contact we already knew by phone', async () => {
    // Transition payload: Meta sends both keys. We match on the phone
    // and stamp the BSUID so the next phone-less message still finds
    // this row instead of forking a new one.
    mockFindExistingContact.mockResolvedValue({
      id: 'contact-1',
      name: 'Pablo',
      phone: '16505551234',
    })

    await runWebhook(
      {
        id: 'wamid.BOTH',
        from: '16505551234',
        from_user_id: 'US.13491208655302741918',
        timestamp: '1700000000',
        type: 'text',
        text: { body: 'hi' },
      },
      [
        {
          profile: { name: 'Pablo', username: 'pablomorales' },
          wa_id: '16505551234',
          user_id: 'US.13491208655302741918',
        },
      ],
    )

    expect(h.state.contactInserts).toHaveLength(0)
    expect(h.state.contactUpdates).toHaveLength(1)
    expect(h.state.contactUpdates[0]).toMatchObject({
      wa_user_id: 'US.13491208655302741918',
      wa_username: 'pablomorales',
    })
    // The number we already had is left alone.
    expect(h.state.contactUpdates[0]).not.toHaveProperty('phone')
  })

  it('fills in the phone once Meta finally discloses it', async () => {
    h.state.contactByWaUserId = {
      id: 'contact-bsuid',
      name: 'Sheena Nelson',
      phone: '',
      wa_user_id: 'US.13491208655302741918',
      wa_username: 'realsheenanelson',
    }

    await runWebhook(
      {
        ...USERNAME_ONLY_MESSAGE,
        id: 'wamid.BSUID3',
        from: '16505551234',
      },
      USERNAME_ONLY_CONTACTS,
    )

    expect(h.state.contactUpdates).toHaveLength(1)
    expect(h.state.contactUpdates[0]).toMatchObject({ phone: '16505551234' })
  })

  it('drops a delivery that carries neither key rather than inventing a contact', async () => {
    mockFindExistingContact.mockResolvedValue(null)

    const res = await runWebhook(
      {
        id: 'wamid.ANON',
        timestamp: '1700000000',
        type: 'text',
        text: { body: 'who am i' },
      },
      [{ profile: { name: 'Nobody' } }],
    )

    expect(h.state.contactInserts).toHaveLength(0)
    expect(h.state.upsertCalls).toHaveLength(0)
    // Still a 200 — Meta must not be told to retry a payload we can
    // never process.
    expect(
      (res as unknown as { init?: { status?: number } }).init?.status,
    ).toBe(200)
  })

  it('leaves the legacy phone-only payload behaving exactly as before', async () => {
    await runWebhook()

    expect(mockFindExistingContact).toHaveBeenCalledWith(
      expect.anything(),
      'acc-1',
      '15551230000',
      { throwOnError: true },
    )
    expect(h.state.contactInserts).toHaveLength(0)
    expect(h.state.contactUpdates).toHaveLength(0)
    expect(h.state.upsertCalls).toHaveLength(1)
  })
})

describe('inbound webhook: contact name backfill (#519 regression guard)', () => {
  it('never overwrites an edited name with the phone number', async () => {
    // Meta sends no profile name. The display fallback would resolve to
    // the phone number, and writing that back would replace whatever an
    // agent typed on the contact — on every single inbound message.
    mockFindExistingContact.mockResolvedValue({
      id: 'contact-1',
      name: 'Ada (VIP, calls Mondays)',
      phone: '15551230000',
    })

    await runWebhook(TEXT_MESSAGE, [{ wa_id: '15551230000', profile: {} }])

    expect(h.state.contactUpdates).toHaveLength(0)
  })

  it('keeps a saved name while refreshing wa_profile_name when the WhatsApp profile name differs', async () => {
    mockFindExistingContact.mockResolvedValue({
      id: 'contact-1',
      name: 'Ada (VIP, calls Mondays)',
      phone: '15551230000',
    })

    await runWebhook()

    expect(h.state.contactUpdates).toHaveLength(1)
    expect(h.state.contactUpdates[0]).toMatchObject({ wa_profile_name: 'Ada' })
    expect(h.state.contactUpdates[0]).not.toHaveProperty('name')
  })

  it('keeps a saved name while still recording the WhatsApp user id', async () => {
    mockFindExistingContact.mockResolvedValue({
      id: 'contact-1',
      name: 'Ada (VIP, calls Mondays)',
      phone: '15551230000',
    })

    await runWebhook(
      { ...TEXT_MESSAGE, from_user_id: 'US.13491208655302741918' },
      LEGACY_CONTACTS,
    )

    expect(h.state.contactUpdates).toHaveLength(1)
    expect(h.state.contactUpdates[0]).toMatchObject({
      wa_user_id: 'US.13491208655302741918',
      wa_profile_name: 'Ada',
    })
    expect(h.state.contactUpdates[0]).not.toHaveProperty('name')
  })

  it('names a contact saved without a name', async () => {
    mockFindExistingContact.mockResolvedValue({
      id: 'contact-1',
      name: null,
      phone: '15551230000',
    })

    await runWebhook()

    expect(h.state.contactUpdates[0]).toMatchObject({
      name: 'Ada',
      wa_profile_name: 'Ada',
    })
  })

  it('records a username without renaming the contact', async () => {
    mockFindExistingContact.mockResolvedValue({
      id: 'contact-1',
      name: '15551230000',
      phone: '15551230000',
    })

    await runWebhook(TEXT_MESSAGE, [
      { wa_id: '15551230000', profile: { username: 'ada' } },
    ])

    expect(h.state.contactUpdates[0]).toMatchObject({ wa_username: 'ada' })
    expect(h.state.contactUpdates[0]).not.toHaveProperty('name')
  })
})

describe('inbound webhook: Click-to-WhatsApp referral source (#725)', () => {
  const REFERRAL_MESSAGE = {
    ...TEXT_MESSAGE,
    referral: {
      source_type: 'ad',
      source_id: '120200000000000',
      source_url: 'https://fb.me/3cr4Wqqkv',
      headline: 'Spring sale',
      ctwa_clid: 'ARAkLkA8rmlFeiCktEJQ',
    },
  }

  it('stores the referral as the first-touch source', async () => {
    await runWebhook(REFERRAL_MESSAGE)

    expect(h.state.contactUpdates).toContainEqual({
      referral_source: {
        source_type: 'ad',
        source_id: '120200000000000',
        source_url: 'https://fb.me/3cr4Wqqkv',
        headline: 'Spring sale',
        ctwa_clid: 'ARAkLkA8rmlFeiCktEJQ',
      },
      referral_received_at: '2023-11-14T22:13:20.000Z',
    })
  })

  it('leaves an existing first-touch source alone', async () => {
    mockFindExistingContact.mockResolvedValue({
      id: 'contact-1',
      name: 'Ada',
      wa_profile_name: 'Ada',
      phone: '15551230000',
      referral_source: { source_type: 'post', headline: 'Earlier post' },
    })

    await runWebhook(REFERRAL_MESSAGE)

    expect(h.state.contactUpdates).toHaveLength(0)
  })

  it('writes nothing for a message without a referral', async () => {
    await runWebhook()

    expect(h.state.contactUpdates).toHaveLength(0)
  })
})

describe('template-lifecycle webhooks: WABA id is threaded to the handler (#534)', () => {
  it('passes entry.id as wabaId so an unknown template can be stubbed for the right account', async () => {
    const value = {
      event: 'APPROVED',
      message_template_id: '4242',
      message_template_name: 'created_in_meta',
      message_template_language: 'en_US',
    }
    const body = {
      entry: [
        {
          id: 'WABA-1',
          changes: [{ field: 'message_template_status_update', value }],
        },
      ],
    }
    const req = signedPost(JSON.stringify(body))

    await POST(req)
    for (const cb of h.state.afterCallbacks) await cb()

    const mockHandle = vi.mocked(handleTemplateWebhookChange)
    expect(mockHandle).toHaveBeenCalledTimes(1)
    expect(mockHandle.mock.calls[0][0]).toEqual({
      field: 'message_template_status_update',
      value,
      wabaId: 'WABA-1',
      signer: { secret: 'app-secret', hasOtherApps: false },
    })
    // A template event must not fall through to the messaging branch.
    expect(h.state.upsertCalls).toHaveLength(0)
  })
})

describe('status webhook: failed statuses keep Meta\'s reason (#535)', () => {
  const FAILED_STATUS = {
    id: 'wamid.OUT1',
    status: 'failed',
    timestamp: '1700000100',
    recipient_id: '15551230000',
    errors: [
      {
        code: 131049,
        title: 'This message was not delivered to maintain healthy ecosystem engagement.',
        message: 'This message was not delivered to maintain healthy ecosystem engagement.',
        error_data: {
          details:
            'In order to maintain a healthy ecosystem engagement, the message failed to be delivered.',
        },
        href: 'https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/',
      },
    ],
  }

  it('hands code, title and details to the message status sync with the status', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await runStatusWebhook(FAILED_STATUS)
    } finally {
      warn.mockRestore()
    }

    expect(h.applyMessageStatus).toHaveBeenCalledTimes(1)
    expect(h.applyMessageStatus.mock.calls[0][2]).toEqual({
      wamid: 'wamid.OUT1',
      status: 'failed',
      failure: {
        code: 131049,
        title: FAILED_STATUS.errors[0].title,
        details: FAILED_STATUS.errors[0].error_data.details,
      },
      statusAt: new Date(1700000100 * 1000).toISOString(),
    })
  })

  it('logs one warning line carrying the wamid, code and title', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await runStatusWebhook(FAILED_STATUS)
      expect(warn).toHaveBeenCalledTimes(1)
      const line = String(warn.mock.calls[0][0])
      expect(line).toContain('wamid.OUT1')
      expect(line).toContain('131049')
      expect(line).toContain(FAILED_STATUS.errors[0].title)
      expect(line).toContain(FAILED_STATUS.errors[0].error_data.details)
    } finally {
      warn.mockRestore()
    }
  })

  it('folds the reason into broadcast_recipients.error_message', async () => {
    h.state.broadcastRecipient = { id: 'rec-1', status: 'sent' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await runStatusWebhook(FAILED_STATUS)
    } finally {
      warn.mockRestore()
    }

    expect(h.state.recipientUpdates).toHaveLength(1)
    expect(h.state.recipientUpdates[0].status).toBe('failed')
    const reason = String(h.state.recipientUpdates[0].error_message)
    expect(reason).toContain('131049')
    expect(reason).toContain(FAILED_STATUS.errors[0].title)
    expect(reason).toContain(FAILED_STATUS.errors[0].error_data.details)
  })

  it('a failed status with no errors array still flips status and stores no reason', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await runStatusWebhook({ ...FAILED_STATUS, errors: undefined })
    } finally {
      warn.mockRestore()
    }
    expect(warn).not.toHaveBeenCalled()
    expect(h.applyMessageStatus.mock.calls[0][2]).toMatchObject({
      status: 'failed',
      failure: null,
    })
  })

  it('a plain delivered status updates only status — error columns untouched', async () => {
    h.state.broadcastRecipient = { id: 'rec-1', status: 'sent' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await runStatusWebhook({
        id: 'wamid.OUT1',
        status: 'delivered',
        timestamp: '1700000100',
        recipient_id: '15551230000',
      })
    } finally {
      warn.mockRestore()
    }

    expect(warn).not.toHaveBeenCalled()
    expect(h.applyMessageStatus.mock.calls[0][2]).toMatchObject({
      status: 'delivered',
      failure: null,
    })
    expect(h.state.recipientUpdates).toHaveLength(1)
    expect(h.state.recipientUpdates[0]).not.toHaveProperty('error_message')
    expect(h.state.recipientUpdates[0]).not.toHaveProperty('error_code')
  })

  it('a late delivered status never regresses a recipient that is already read', async () => {
    h.state.broadcastRecipient = { id: 'rec-1', status: 'read' }
    await runStatusWebhook({
      id: 'wamid.OUT1',
      status: 'delivered',
      timestamp: '1700000100',
      recipient_id: '15551230000',
    })

    expect(h.applyMessageStatus.mock.calls[0][2]).toMatchObject({
      status: 'delivered',
    })
    expect(h.state.recipientUpdates).toHaveLength(0)
  })
})

describe('inbound webhook: automation waiting for a reply', () => {
  const triggersFired = () =>
    h.runAutomationsForTrigger.mock.calls.map(
      (call) => (call[0] as { triggerType: string }).triggerType,
    )

  it('offers the message to a waiting automation before any trigger fires', async () => {
    await runWebhook()

    expect(h.resumeAwaitingReply).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({ message_text: 'hello' }),
      }),
    )
    // Nothing was waiting, so the content triggers fire as normal.
    expect(triggersFired()).toEqual(
      expect.arrayContaining(['new_message_received', 'keyword_match']),
    )
  })

  it('suppresses content triggers and AI reply when a waiting automation took it', async () => {
    h.resumeAwaitingReply.mockResolvedValue(true)

    await runWebhook()

    expect(triggersFired()).not.toContain('new_message_received')
    expect(triggersFired()).not.toContain('keyword_match')
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it('leaves the message to a flow that consumed it', async () => {
    h.dispatchInboundToFlows.mockResolvedValue({ consumed: true })

    await runWebhook()

    expect(h.resumeAwaitingReply).not.toHaveBeenCalled()
  })
})

describe('inbound webhook: oversized body cap', () => {
  it('answers 413 for a body over the cap and schedules no processing', async () => {
    const before = h.state.afterCallbacks.length
    const res = (await POST(signedPost('x'.repeat(MAX_WEBHOOK_BODY_BYTES + 1)))) as unknown as {
      init?: { status?: number }
    }
    expect(res.init?.status).toBe(413)
    expect(h.state.afterCallbacks).toHaveLength(before)
  })

  it('answers 413 from the declared Content-Length alone', async () => {
    const before = h.state.afterCallbacks.length
    const req = new Request('http://localhost/api/whatsapp/webhook', {
      method: 'POST',
      headers: { 'content-length': String(MAX_WEBHOOK_BODY_BYTES + 1), 'x-hub-signature-256': 'sha256=stub' },
      body: '{}',
    })
    const res = (await POST(req)) as unknown as { init?: { status?: number } }
    expect(res.init?.status).toBe(413)
    expect(h.state.afterCallbacks).toHaveLength(before)
  })

  it('lets a body at the cap through to JSON parsing', async () => {
    const res = (await POST(signedPost('x'.repeat(MAX_WEBHOOK_BODY_BYTES)))) as unknown as {
      init?: { status?: number }
    }
    expect(res.init?.status).toBe(400)
  })
})

describe('status webhook: scoped to the receiving number', () => {
  const DELIVERED = {
    id: 'wamid.OUT1',
    status: 'delivered',
    timestamp: '1700000100',
    recipient_id: '15551230000',
  }

  it('resolves the account from metadata.phone_number_id before touching messages', async () => {
    await runStatusWebhook(DELIVERED)

    expect(h.state.whatsappConfigLookups).toEqual([
      { columns: '*', value: 'pn-1' },
    ])
    expect(h.applyMessageStatus).toHaveBeenCalledWith(
      expect.anything(),
      'acc-1',
      expect.objectContaining({ wamid: 'wamid.OUT1' }),
    )
  })

  it('dispatches message.status_updated to that account for each row that advanced', async () => {
    h.applyMessageStatus.mockResolvedValue([{ id: 'm1', conversation_id: 'conv-9' }])

    await runStatusWebhook(DELIVERED)

    expect(h.dispatchWebhookEvent).toHaveBeenCalledTimes(1)
    expect(h.dispatchWebhookEvent.mock.calls[0].slice(1)).toEqual([
      'acc-1',
      'message.status_updated',
      {
        whatsapp_message_id: 'wamid.OUT1',
        conversation_id: 'conv-9',
        status: 'delivered',
      },
    ])
  })

  it('dispatches nothing when the status was stale and moved no row', async () => {
    await runStatusWebhook(DELIVERED)
    expect(h.dispatchWebhookEvent).not.toHaveBeenCalled()
  })

  it('processes BSUID-only v24+ status webhooks where recipient_id and conversation are omitted', async () => {
    h.applyMessageStatus.mockResolvedValue([{ id: 'm2', conversation_id: 'conv-10' }])

    await runStatusWebhook({
      id: 'wamid.BSUID1',
      status: 'delivered',
      timestamp: '1750030073',
      recipient_user_id: 'US.13491208655302741918',
    })

    expect(h.applyMessageStatus).toHaveBeenCalledWith(
      expect.anything(),
      'acc-1',
      expect.objectContaining({
        wamid: 'wamid.BSUID1',
        status: 'delivered',
        failure: null,
      }),
    )
    expect(h.dispatchWebhookEvent).toHaveBeenCalledTimes(1)
  })
})

describe('inbound webhook: first_inbound_message fires once', () => {
  const firstInboundRuns = () =>
    h.runAutomationsForTrigger.mock.calls.filter(
      ([arg]) => arg.triggerType === 'first_inbound_message',
    ).length

  it('claims the conversation atomically so a concurrent second message does not refire it', async () => {
    await runWebhook()
    h.state.afterCallbacks = []
    await runWebhook({ ...TEXT_MESSAGE, id: 'wamid.TEST2' })

    expect(h.state.firstInboundClaims).toBe(2)
    expect(firstInboundRuns()).toBe(1)
  })

  it('does not claim on a replayed delivery', async () => {
    h.state.messageUpsertResult = []
    await runWebhook()
    expect(h.state.firstInboundClaims).toBe(0)
  })
})

describe('inbound webhook: saved before Meta is told "received"', () => {
  const POOL_TIMEOUT = {
    code: 'PGRST003',
    message: 'Timed out acquiring connection from connection pool.',
  }
  const status = (res: unknown) =>
    (res as { init?: { status?: number } }).init?.status
  const drain = async () => {
    for (const cb of h.state.afterCallbacks.splice(0)) await cb()
  }
  const SECOND_MESSAGE = { ...TEXT_MESSAGE, id: 'wamid.TEST2', text: { body: 'again' } }
  const batchRequest = () =>
    signedPost(
      JSON.stringify({
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: 'pn-1' },
                  contacts: LEGACY_CONTACTS,
                  messages: [TEXT_MESSAGE, SECOND_MESSAGE],
                },
              },
            ],
          },
        ],
      }),
    )

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('has the message stored by the time it answers 200, and runs the bots afterwards', async () => {
    const res = await POST(inboundRequest())

    expect(status(res)).toBe(200)
    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()

    await drain()
    expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1)
  })

  it.each(['config', 'conversation', 'message'])(
    'asks Meta to resend when the database is unreachable at the %s step',
    async (step) => {
      h.state.dbErrors[step] = [POOL_TIMEOUT]

      const res = await POST(inboundRequest())
      await drain()

      expect(status(res)).toBe(503)
      expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
      expect(h.state.rpcCalls).toHaveLength(0)
    },
  )

  it('asks Meta to resend when the contact cannot be looked up, without creating a second one', async () => {
    mockFindExistingContact.mockRejectedValueOnce(POOL_TIMEOUT)

    const res = await POST(inboundRequest())

    expect(status(res)).toBe(503)
    expect(h.state.contactInserts).toHaveLength(0)
  })

  it('asks Meta to resend when a new contact cannot be created', async () => {
    mockFindExistingContact.mockResolvedValueOnce(null)
    h.state.dbErrors.createContact = [POOL_TIMEOUT]

    expect(status(await POST(inboundRequest()))).toBe(503)
  })

  it('processes the redelivery normally once the database is back', async () => {
    h.state.dbErrors.message = [POOL_TIMEOUT]
    expect(status(await POST(inboundRequest()))).toBe(503)
    await drain()

    expect(status(await POST(inboundRequest()))).toBe(200)
    await drain()

    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1)
  })

  it('still runs the bots for the message that was saved when its neighbour was not', async () => {
    h.state.dbErrors.message = [null, POOL_TIMEOUT]

    const res = await POST(batchRequest())
    await drain()

    expect(status(res)).toBe(503)
    expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1)
    expect(h.dispatchInboundToFlows.mock.calls[0][0].message.meta_message_id).toBe('wamid.TEST1')
  })

  it('carries on with the rest of the batch when the first message fails', async () => {
    h.state.dbErrors.message = [POOL_TIMEOUT]

    const res = await POST(batchRequest())
    await drain()

    expect(status(res)).toBe(503)
    expect(h.dispatchInboundToFlows.mock.calls[0][0].message.meta_message_id).toBe('wamid.TEST2')
  })

  it('does not ask for a resend of a row the database will never accept', async () => {
    h.state.dbErrors.message = [{ code: '23514', message: 'violates check constraint' }]

    expect(status(await POST(inboundRequest()))).toBe(200)
  })

  it('stops waiting on a hung database, and still runs the bots if the save lands late', async () => {
    vi.useFakeTimers()
    try {
      let release = () => {}
      h.state.configGate = new Promise<void>((resolve) => {
        release = resolve
      })

      const pending = POST(inboundRequest())
      await vi.advanceTimersByTimeAsync(12_000)
      expect(status(await pending)).toBe(503)

      release()
      const draining = drain()
      await vi.runAllTimersAsync()
      await draining
    } finally {
      vi.useRealTimers()
    }
    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1)
  })

  it('announces a new conversation even when saving its first message fails', async () => {
    h.state.conversation = null
    h.state.dbErrors.message = [POOL_TIMEOUT]

    await POST(inboundRequest())
    await drain()

    expect(h.dispatchWebhookEvent.mock.calls.map((call) => call[2])).toEqual([
      'conversation.created',
    ])
  })

  it('asks Meta to resend a status when its account cannot be resolved', async () => {
    h.state.dbErrors.config = [POOL_TIMEOUT]

    const res = await runStatusWebhook({
      id: 'wamid.OUT',
      status: 'delivered',
      timestamp: '1700000000',
    })

    expect(status(res)).toBe(503)
    expect(h.applyMessageStatus).not.toHaveBeenCalled()
  })

  it('asks Meta to resend a reaction that could not be stored', async () => {
    h.state.replyContextParent = { id: 'msg-0' }
    h.state.dbErrors.reaction = [POOL_TIMEOUT]
    const reaction = {
      id: 'wamid.REACT',
      from: '15551230000',
      timestamp: '1700000000',
      type: 'reaction',
      reaction: { message_id: 'wamid.OUT', emoji: '👍' },
    }

    expect(status(await POST(inboundRequest(reaction)))).toBe(503)
    expect(status(await POST(inboundRequest(reaction)))).toBe(200)
    expect(h.state.reactionUpserts).toHaveLength(2)
  })

  it('answers Meta without waiting for a photo to be copied', async () => {
    const res = await POST(
      inboundRequest({
        id: 'wamid.IMG2',
        from: '15551230000',
        timestamp: '1700000000',
        type: 'image',
        image: { id: '1234567890123456', mime_type: 'image/jpeg' },
      }),
    )

    expect(status(res)).toBe(200)
    expect(mockGetMediaUrl).not.toHaveBeenCalled()
    await drain()
    expect(h.state.messageUpdates).toHaveLength(1)
  })
})
