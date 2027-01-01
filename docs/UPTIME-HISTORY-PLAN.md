# Endpoint uptime history: what it needs (not built)

Today the passport's endpoint uptime only counts the "Run live check" presses of the current visit. A real history between visits needs
something that checks on a schedule and somewhere to keep the results. Both need setup that only the project owner can do, so it is not built.

A history kept in each visitor's own browser would need no setup, but it would only hold that one person's hand-picked checks. Shown as "uptime"
it would look like a measurement of the agent while measuring nothing steady, so it was left out on purpose.

## What to set up

1. **A place to keep results.** Connect one storage product to the Vercel project (for example Vercel KV / Upstash Redis or Vercel Blob from
   the Vercel Marketplace). Connecting it adds its environment variables to the project automatically. It may have a cost depending on the plan.
2. **A schedule.** Add a Vercel cron (a `crons` entry in `vercel.json`) that calls a new function, for example `/api/uptime-cron`, every few
   minutes. Vercel limits how often a cron may run on the free plan, so check the current limit in Vercel's docs. If it is too slow, use a
   Pro plan or an outside scheduler that calls the same URL (for example a GitHub Actions schedule).
3. **A secret for the schedule.** Add `CRON_SECRET` (any long random string) in the Vercel project settings, so only the scheduler can call
   the function.

## What I would then build (frontend and server, no contract changes)

- `/api/uptime-cron`: reads the V3 agents that declare a health, website or MCP endpoint, checks each one through the same guarded fetch as
  `/api/site-check` (public addresses only, 3 redirects, short timeout, size cap), and stores one row per check: agent, time, reachable or not, milliseconds.
- `/api/uptime?chain=...&agent=...`: returns the last 30 days as counts and a percentage.
- The passport's "Endpoint uptime" line then reads "Uptime over the last 30 days: 98.7% (412 checks by PulseRank's monitor)", labelled as
  informational and never part of the score. With no data it keeps saying "No uptime checks yet".
- Tests for the storage format, the percentage, the empty state, the secret check and the SSRF guard, as for the other functions.
