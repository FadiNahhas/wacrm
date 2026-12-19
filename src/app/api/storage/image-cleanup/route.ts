import { NextResponse } from 'next/server'
import { refuseUnlessCron } from '@/lib/auth/cron'
import { supabaseAdmin } from '@/lib/automations/admin-client'

/**
 * Weekly cleanup of old chat images (customer and agent). Only images in
 * `chat-media` are touched: audio, video and documents stay, and so does
 * any image a template, automation, flow or recent message still uses.
 *
 * GET previews, POST deletes permanently. Supabase Cron is the scheduler.
 */
const BUCKET = 'chat-media'
const KEEP_DAYS = 7
const BATCH = 500
const MAX_BATCHES = 20

function cutoff(): string {
  return new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString()
}

async function listExpired(before: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin().rpc('list_expired_chat_images', {
    p_before: before,
    p_limit: BATCH,
  })
  if (error) throw new Error(error.message)
  return ((data ?? []) as { name: string }[]).map((row) => row.name)
}

function failed(error: unknown, deleted = 0): NextResponse {
  const message = error instanceof Error ? error.message : String(error)
  console.error('[image-cleanup] failed:', message)
  return NextResponse.json({ error: message, deleted }, { status: 500 })
}

export async function GET(request: Request) {
  const refused = refuseUnlessCron(request)
  if (refused) return refused
  try {
    const before = cutoff()
    const names = await listExpired(before)
    return NextResponse.json({ before, would_delete: names.length, capped: names.length === BATCH })
  } catch (error) {
    return failed(error)
  }
}

export async function POST(request: Request) {
  const refused = refuseUnlessCron(request)
  if (refused) return refused

  const admin = supabaseAdmin()
  const before = cutoff()
  let deleted = 0
  try {
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const names = await listExpired(before)
      if (names.length === 0) break
      const { data, error } = await admin.storage.from(BUCKET).remove(names)
      if (error) throw new Error(error.message)
      // Nothing removed means the next page would be the same one.
      if (!data?.length) throw new Error('storage removed none of the listed images')
      deleted += data.length
    }

    // The bubble shows "Photo unavailable" once its link is gone. Runs
    // after the files so an interrupted job heals on the next run.
    const { data: cleared, error } = await admin.rpc('clear_missing_chat_image_links', {
      p_before: before,
    })
    if (error) throw new Error(error.message)
    return NextResponse.json({ before, deleted, links_cleared: cleared ?? 0 })
  } catch (error) {
    return failed(error, deleted)
  }
}
