import { supabaseAdmin } from '@/lib/flows/admin-client'
import {
  engineSendInteractiveButtons,
  engineSendMedia,
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send'
import { BotMessageNotSavedError } from '@/lib/whatsapp/engine-send'
import { uploadMedia } from '@/lib/whatsapp/meta-api'
import type { Reply, ReplyImage } from './replies'

export interface SendTarget {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
}

/** Well inside the 30 days Meta keeps an upload. */
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000
const uploads = new Map<string, { id: string; at: number }>()

async function uploadedPicture(accountId: string, image: ReplyImage): Promise<string> {
  const cacheKey = `${accountId}/${image}`
  const known = uploads.get(cacheKey)
  if (known && Date.now() - known.at < UPLOAD_TTL_MS) return known.id

  const site = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, '')
  if (!site) throw new Error('NEXT_PUBLIC_SITE_URL is not set')
  const response = await fetch(`${site}/support/${image}.png`, { signal: AbortSignal.timeout(5000) })
  if (!response.ok) throw new Error(`picture ${image} returned ${response.status}`)
  const credentials = await loadAccountMetaCredentials(supabaseAdmin(), accountId)
  const id = await uploadMedia({
    ...credentials,
    bytes: await response.blob(),
    mimeType: 'image/png',
    filename: `${image}.png`,
  })
  uploads.set(cacheKey, { id, at: Date.now() })
  return id
}

/** True when WhatsApp took the message, also if our own copy was not saved. */
async function accepted(what: string, send: () => Promise<unknown>): Promise<boolean> {
  try {
    await send()
    return true
  } catch (error) {
    console.error(`[support-bot] ${what}:`, error instanceof Error ? error.message : error)
    return error instanceof BotMessageNotSavedError
  }
}

/**
 * Send an approved reply. A picture that cannot be sent falls back to the
 * text alone. False means nothing reached the customer. Never throws.
 */
export async function sendReply(target: SendTarget, reply: Reply): Promise<boolean> {
  const { text, image, buttons } = reply
  if (image) {
    const sent = await accepted('picture not sent', async () =>
      engineSendMedia({
        ...target,
        kind: 'image',
        mediaId: await uploadedPicture(target.accountId, image),
        mediaUrl: `/support/${image}.png`,
        caption: text,
      }),
    )
    if (sent) return true
    uploads.delete(`${target.accountId}/${image}`)
  }
  if (buttons) {
    return accepted('buttons not sent', () =>
      engineSendInteractiveButtons({ ...target, bodyText: text, buttons }),
    )
  }
  return accepted('text not sent', () => engineSendText({ ...target, text }))
}
