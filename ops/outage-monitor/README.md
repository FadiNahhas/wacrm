# Outage monitor

A Cloudflare Worker that checks `/api/health` every minute and posts to Discord:

- after three failed checks in a row,
- every hour while the outage lasts,
- once the app is back.

It runs on Cloudflare because an alert that lives in Supabase or Vercel goes
down together with the thing it watches.

## Deploy

Put both secrets in `.dev.vars` (ignored by git), deploy, then delete the file:

```sh
cd ops/outage-monitor
# DISCORD_WEBHOOK_URL=...      where alerts are posted
# DATABASE_DASHBOARD_URL=...   the page with "Restart project"
npx wrangler@4 deploy --secrets-file .dev.vars
```

The first successful check posts "Outage alerts are on", which proves the
Discord address works. If Discord refuses it, the Worker tries again every minute.

## Change it

`src/monitor.ts` holds the rules and the wording; its tests run with the rest
of the suite (`npm test`). For `src/index.ts`, run
`npx wrangler@4 types && npx wrangler@4 deploy --dry-run` here.
