# Operations — quick reference

Where things live and how to operate them in production. Use this when on-call.

## Where to look

| Concern                     | Surface                                      |
| --------------------------- | -------------------------------------------- |
| Errors (web + functions)    | Sentry → joblify-web project                 |
| Function logs + traces      | Vercel Observability → joblify-web           |
| Web vitals + RUM            | Vercel Speed Insights                        |
| Page traffic                | Vercel Analytics                             |
| DB metrics                  | Neon console → joblify project               |
| Cache + rate limits         | Upstash console → joblify-redis              |
| Search index                | Algolia dashboard → jobs / companies indexes |
| Email deliveries            | Resend dashboard                             |
| Auth, MFA, OAuth            | Clerk dashboard                              |
| Bot protection              | Vercel BotID stats                           |
| AI spend + provider routing | Vercel AI Gateway                            |

## Crons (configured in `vercel.ts`)

| Path                             | Schedule (UTC) | What it does                                                            |
| -------------------------------- | -------------- | ----------------------------------------------------------------------- |
| `/api/v1/cron/digest-email`      | `0 8 * * *`    | Daily new-jobs digest via Resend                                        |
| `/api/v1/cron/retention`         | `0 2 * * *`    | Hard-delete expired soft-deletes, purge old views/invites/notifications |
| `/api/v1/cron/algolia-reconcile` | `*/15 * * * *` | Re-index recently-updated jobs                                          |

Manual trigger:

```bash
curl -H "Authorization: Bearer ${CRON_SECRET}" "${URL}/api/v1/cron/<name>"
```

## Common runbook plays

**Search returning empty results.** Check Algolia dashboard → recent indexing operations. If empty, run reconcile cron manually. If still empty, check `algolia.ts` API key + `KV_REST_API_URL` env vars.

**Apply flow rejecting requests.** Likely BotID confidence dropped or apply rate limit hit. Check Vercel BotID logs + Upstash key `joblify:apply:*` counter for the user.

**Mass email failures.** Resend dashboard → suppression list. New domain reputation issue: pause `digest-email` cron until investigated. Don't disable transactional (apply confirmation + status change) — those are non-replayable. A refused transactional send logs `status email send failed`, `email send failed` (apply confirmation) or `verification email failed`, each with a Sentry event carrying the Resend error name.

**A candidate says they get no emails.** Look up their `users` row. `emailSuppressedAt` set with reason `BOUNCED` means mail to that address bounced: they change the address under Manage account (Clerk), and the Clerk webhook clears the suppression. Their applications page already says so. A complaint switches only the digest off (`digestOptIn = false`); transactional mail still goes out.

**Sentry new P0 in production.** Use Vercel Rolling Releases to roll back to the previous deployment (one click). Then debug in a preview.

**DB query slow.** Neon console → metrics → slow query log. If a `pgvector` similarity query is hot, check that the HNSW index is created. If a `tsv` FTS query is slow, ensure `pg_trgm` gin index exists on `tsv`.

**Mongo legacy still receiving writes.** Should not happen post-cutover. If it does: legacy `Joblify-backend` is still deployed somewhere — confirm Render project is paused.

**A verified company is scamming jobseekers.** Sign in as an admin and open `/admin`. If a report names one of its jobs, choose **Remove job**, give the reason, and check **Also revoke … verification**. Otherwise find the company under **Verified companies** and choose **Revoke** with a reason. The company reads the reason. Its published jobs leave search, everyone who applied to them is warned not to send money, and its chats close. "Changed or was reviewed since you loaded" means another admin acted first: reload and check. To reinstate a company cleared on appeal, it resubmits from `/employer-setup` and you verify it from the pending queue; it then republishes its archived jobs itself.

**Need to restore the database.** Don't improvise — follow the production restore procedure in [DATABASE.md](./DATABASE.md#backups--dr), not the quarterly drill steps (those intentionally tear the restored branch down). Target RTO is < 4h.

**Retention cron looks wrong (0 deletes for days, or a sudden spike).** Confirm it actually ran: Vercel Observability → Functions → `/api/v1/cron/retention` → check invocation history and response body counts. Manually trigger with the curl command above to see fresh counts. Cross-check against the policy table in [COMPLIANCE.md](./COMPLIANCE.md#retention-policy) — a spike usually means a backlog from a prior failed run (harmless, it'll catch up), a silence usually means the cron stopped firing (check `vercel.ts` crons config didn't get dropped in a deploy) or `CRON_SECRET` rotated without updating Vercel env.

**Job chat area shows candidates who are not shortlisted.** A job chat area seats only candidates whose application to that job is shortlisted or further (`CHAT_JOIN_STATUSES` in `lib/applications/transitions.ts`). Seats granted before that rule shipped stay until you remove them. From `apps/web`, run the cleanup script. It reports by default and deletes only with `--apply`:

```bash
DATABASE_URL=<target database URL> bun run scripts/cleanup-stale-chat-seats.ts           # report counts per chat area
DATABASE_URL=<target database URL> bun run scripts/cleanup-stale-chat-seats.ts --apply   # delete those seats
```

Bun loads `.env.local` automatically, so without an explicit `DATABASE_URL` the script uses the database that file names. The script removes only job-seeker seats in job chat areas. It never removes a company seat or a seat in a virtual-intern area. It is safe to rerun: a second run reports 0.

## Secrets rotation cadence

- Clerk webhook secret: rotate on any suspicion of leak.
- `CRON_SECRET`: rotate every 90 days; update Vercel env, redeploy.
- `RESEND_API_KEY`: rotate yearly or on rotation policy.
- `ALGOLIA_ADMIN_API_KEY`: rotate yearly.
- `AI_GATEWAY_API_KEY`: rotate yearly.
- Database URL: rotate via Neon — Marketplace integration handles propagation.

## SLOs (V1)

- Availability: 99.5% monthly.
- p95 LCP (`/jobs/[slug]`) on 4G: < 2.0s.
- p95 API latency (search, applications, notifications): < 300ms.
- Sentry error rate: < 0.5% monthly average.
- Cron success rate: 100% on `retention`, 99% on others.

Below SLO → write a postmortem; we treat misses seriously.
