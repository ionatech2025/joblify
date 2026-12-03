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

**Sentry new P0 in production.** Use Vercel Rolling Releases to roll back to the previous deployment (one click). Then debug in a preview. Never roll back to a build from before the private chat switch (commit `3566e16`, live 2026-12-03 14:59 UTC): it reads the old shared rooms by frozen seats and would show them to candidates rejected, withdrawn or departed since. Fix forward instead.

**DB query slow.** Neon console → metrics → slow query log. If a `pgvector` similarity query is hot, check that the HNSW index is created. If a `tsv` FTS query is slow, ensure `pg_trgm` gin index exists on `tsv`.

**Mongo legacy still receiving writes.** Should not happen post-cutover. If it does: legacy `Joblify-backend` is still deployed somewhere — confirm Render project is paused.

**A verified company is scamming jobseekers.** Sign in as an admin and open `/admin`. If a report names one of its jobs, choose **Remove job**, give the reason, and check **Also revoke … verification**. Otherwise find the company under **Verified companies** and choose **Revoke** with a reason. The company reads the reason. Its published jobs leave search, everyone who applied to them is warned not to send money, and its chats close. "Changed or was reviewed since you loaded" means another admin acted first: reload and check. To reinstate a company cleared on appeal, it resubmits from `/employer-setup` and you verify it from the pending queue; it then republishes its archived jobs itself.

**Need to restore the database.** Don't improvise — follow the production restore procedure in [DATABASE.md](./DATABASE.md#backups--dr), not the quarterly drill steps (those intentionally tear the restored branch down). Target RTO is < 4h.

**Retention cron looks wrong (0 deletes for days, or a sudden spike).** Confirm it actually ran: Vercel Observability → Functions → `/api/v1/cron/retention` → check invocation history and response body counts. Manually trigger with the curl command above to see fresh counts. Cross-check against the policy table in [COMPLIANCE.md](./COMPLIANCE.md#retention-policy) — a spike usually means a backlog from a prior failed run (harmless, it'll catch up), a silence usually means the cron stopped firing (check `vercel.ts` crons config didn't get dropped in a deploy) or `CRON_SECRET` rotated without updating Vercel env.

**Private chat threads: after deploy 2, and before deploy 3.** Deploy 2 is the release that contains the migration `20261202140000_chat_threads_catch_up`. Background: [DATABASE.md](./DATABASE.md#private-chat-threads-2026-12-02).

1. The release after deploy 2 carries the migration `20261203170000_chat_threads_stragglers`. It copies what the previous build wrote to the rooms while deploy 2 was building. Deploy it in a quiet hour, not around 02:00 UTC. Do not run `chat_threads_backfill()` by hand: DATABASE.md says why.
2. Run the read-only check in DATABASE.md. It must return 0.
3. Roll forward only. The build before deploy 2 reads the shared rooms by seats frozen at the switch, so a rollback would show a room to everyone rejected, withdrawn or departed since.

Deploy 3 deletes the shared rooms and is the owner's decision. It needs a Neon snapshot and at least 7 days of deploy 2 in production.

## Respond to a personal data breach

**Needs counsel review before launch.** This plan is not legal advice. Counsel must confirm the notice deadlines, the content of each notice, and how to reach the Personal Data Protection Office.

A personal data breach is any incident where someone who should not have it reads, copies, changes, or deletes personal data, or where we lose it. A leaked database URL, a résumé served to the wrong company, and a processor's own breach all count.

The controller named in `NEXT_PUBLIC_CONTROLLER_NAME` decides whether an incident is a breach and who is told. The person who reads `NEXT_PUBLIC_PRIVACY_EMAIL` acts for the controller. Write that person's name here before launch.

1. Contain the incident first. Follow step 3 of the incident response in [SECURITY.md](./SECURITY.md#incident-response).
2. Write down the date and time you first learned of the incident. Notice deadlines count from then.
3. Collect the facts:
   - When it started, when it stopped, and how it was found.
   - Which data it touched (for example résumés, emails, chat messages) and which accounts. Use `AuditEvent` rows, Sentry, Vercel logs, and the processor's own notice.
   - How many people it affects, and whether any are in Uganda, the EEA, or the UK.
   - The cause, and what you did to contain it.
4. Decide whether personal data was exposed. If you cannot rule it out, treat it as exposed.
5. If personal data was exposed, notify the Personal Data Protection Office immediately; Uganda's Act requires immediate notice, not a fixed window. Include the facts from step 3 and what you did about them. If people in the EEA or UK are affected, also notify the supervisory authority within 72 hours (GDPR Art. 33, see [COMPLIANCE.md](./COMPLIANCE.md#breach-response)).
6. Email every affected person without delay, at their account address. Say what happened, which of their data it involved, what they can do to protect themselves, and how to reach `NEXT_PUBLIC_PRIVACY_EMAIL`. The privacy policy (`app/(marketing)/legal/privacy/page.tsx`) promises this email.
7. Record the breach, even if you decide not to notify anyone. Write down the facts from step 3, the decision in step 4 and why, and each notice you sent with its date. Keep the record outside this repository, because it names people.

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
