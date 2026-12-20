import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  text: vi.fn(),
  media: vi.fn(),
  buttons: vi.fn(),
  upload: vi.fn(),
}))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/flows/meta-send', () => ({
  engineSendText: h.text,
  engineSendMedia: h.media,
  engineSendInteractiveButtons: h.buttons,
  loadAccountMetaCredentials: async () => ({ phoneNumberId: 'pn-1', accessToken: 'token' }),
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({ uploadMedia: h.upload }))

const target = { accountId: 'acc-1', userId: 'user-1', conversationId: 'conv-1', contactId: 'contact-1' }
const picture = { text: 'النص', image: 'review' as const }
let sendReply: typeof import('./send').sendReply
let NotSaved: typeof import('@/lib/whatsapp/engine-send').BotMessageNotSavedError

beforeEach(async () => {
  vi.resetModules()
  ;({ sendReply } = await import('./send'))
  ;({ BotMessageNotSavedError: NotSaved } = await import('@/lib/whatsapp/engine-send'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://crm.example.com/')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('png', { headers: { 'content-type': 'image/png' } })))
  for (const mock of [h.text, h.media, h.buttons]) mock.mockReset().mockResolvedValue({ whatsapp_message_id: 'w' })
  h.upload.mockReset().mockResolvedValue('media-1')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('sendReply', () => {
  it('sends a picture with the text as its caption, as one message', async () => {
    expect(await sendReply(target, picture)).toBe(true)
    expect(fetch).toHaveBeenCalledWith('https://crm.example.com/support/review.png', expect.anything())
    expect(h.media).toHaveBeenCalledTimes(1)
    expect(h.media.mock.calls[0][0]).toMatchObject({
      ...target,
      kind: 'image',
      mediaId: 'media-1',
      mediaUrl: '/support/review.png',
      caption: 'النص',
    })
    expect(h.text).not.toHaveBeenCalled()
  })

  it('uploads each picture once', async () => {
    await sendReply(target, picture)
    await sendReply(target, picture)
    expect(h.upload).toHaveBeenCalledTimes(1)
    await sendReply(target, { text: 'x', image: 'book' })
    expect(h.upload).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['the picture cannot be read', () => vi.mocked(fetch).mockResolvedValue(new Response('', { status: 404 }))],
    ['the upload fails', () => h.upload.mockRejectedValue(new Error('no'))],
    ['the picture is refused', () => h.media.mockRejectedValue(new Error('no'))],
  ])('sends the text alone when %s, and tries the upload again next time', async (_name, arrange) => {
    arrange()
    expect(await sendReply(target, picture)).toBe(true)
    expect(h.text.mock.calls[0][0]).toMatchObject({ ...target, text: 'النص' })
    vi.mocked(fetch).mockClear()
    await sendReply(target, picture)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reports failure when the text cannot be sent either', async () => {
    h.upload.mockRejectedValue(new Error('no'))
    h.text.mockRejectedValue(new Error('no'))
    expect(await sendReply(target, picture)).toBe(false)
    expect(await sendReply(target, { text: 'النص' })).toBe(false)
  })

  it('does not send twice when WhatsApp took the message but our copy was not saved', async () => {
    h.media.mockRejectedValue(new NotSaved('db'))
    h.text.mockRejectedValue(new NotSaved('db'))
    expect(await sendReply(target, picture)).toBe(true)
    expect(h.text).not.toHaveBeenCalled()
    expect(await sendReply(target, { text: 'النص' })).toBe(true)
  })

  it('sends buttons with the greeting', async () => {
    const buttons = [{ id: 'sup_question', title: 'سؤال آخر' }]
    expect(await sendReply(target, { text: 'أهلًا', buttons })).toBe(true)
    expect(h.buttons.mock.calls[0][0]).toMatchObject({ ...target, bodyText: 'أهلًا', buttons })
  })
})
