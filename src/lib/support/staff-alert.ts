import { resolveWebhookUrl } from '@/lib/automations/webhook-url'
import { pinnedFetch } from '@/lib/webhooks/pinned-fetch'

/**
 * Post to the account's support channel (Discord) with a link to the
 * conversation. Never pass the customer's own words. Throws when the channel
 * did not accept it.
 */
export async function alertStaff(args: {
  accountId: string
  conversationId: string
  title: string
  lines: string[]
}): Promise<void> {
  const site = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, '')
  const content = [
    args.title,
    ...args.lines,
    ...(site ? [`Conversation: ${site}/inbox?c=${args.conversationId}`] : []),
  ].join('\n')
  const response = await pinnedFetch(resolveWebhookUrl('secret:support_discord', args.accountId), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`alert returned ${response.status}`)
}
