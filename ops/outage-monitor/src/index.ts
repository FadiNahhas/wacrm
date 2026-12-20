import { DurableObject } from 'cloudflare:workers'
import { formatNotice, readHealth, step, type CheckResult, type MonitorState } from './monitor'

const HEALTH_TIMEOUT_MS = 15_000
const DISCORD_TIMEOUT_MS = 10_000

async function checkHealth(url: string): Promise<CheckResult> {
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    })
    return readHealth(response.status, await response.json().catch(() => null))
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    return { ok: false, cause: 'app', detail: timedOut ? 'no answer in time' : 'unreachable' }
  }
}

/** Remembers the current outage between checks, so each one is reported once. */
export class OutageMonitor extends DurableObject<Env> {
  async record(result: CheckResult): Promise<void> {
    const previous = (await this.ctx.storage.get<MonitorState>('state')) ?? null
    const { notice, next, ifUndelivered } = step(previous, result, Date.now())

    if (!result.ok) console.warn('wacrm check failed', result)
    if (notice) {
      const delivered = await this.notify(
        formatNotice(notice, {
          timeZone: this.env.TIME_ZONE,
          databaseUrl: this.env.DATABASE_DASHBOARD_URL,
        }),
      )
      if (!delivered) {
        if (ifUndelivered) await this.ctx.storage.put('state', ifUndelivered)
        return
      }
    }
    if (JSON.stringify(next) !== JSON.stringify(previous)) {
      await this.ctx.storage.put('state', next)
    }
  }

  private async notify(content: string): Promise<boolean> {
    try {
      const response = await fetch(this.env.DISCORD_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
      })
      if (!response.ok) console.error('Discord refused the alert', response.status)
      return response.ok
    } catch (error) {
      console.error('Discord could not be reached', error instanceof Error ? error.name : 'error')
      return false
    }
  }
}

export default {
  async scheduled(_controller, env) {
    const result = await checkHealth(env.HEALTH_URL)
    await env.MONITOR.getByName('wacrm').record(result)
  },
} satisfies ExportedHandler<Env>
