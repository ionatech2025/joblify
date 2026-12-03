# Database

Postgres on Neon. Schema in `prisma/schema.prisma`. Extensions for full-text, geo, and vector search are colocated in the same database — no separate vector DB until 1M+ rows.

## Provider

**Neon Postgres** via Vercel Marketplace. Auto-injects `DATABASE_URL` (pooled, for serverless) and `DATABASE_URL_UNPOOLED` (direct, for migrations / long connections).

Preview deploys get their own Neon DB branch automatically — created in seconds, destroyed on PR close. Production runs against the default branch.

## Required extensions

Run once on a fresh DB before the first migration:

```sql
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;
```

- `citext` — case-insensitive email column.
- `pgcrypto` — `gen_random_uuid()` for default IDs.
- `pg_trgm` — fuzzy text matching (e.g. typo-tolerant search fallback).
- `postgis` — geo columns + radius queries.
- `vector` (pgvector) — embeddings for resume + JD match scoring.

The Prisma schema declares them in the `datasource db.extensions` block, but Neon doesn't auto-install them — the `bunx prisma db execute --stdin` step in [SETUP.md](./SETUP.md) is required.

## Model graph

```
                    ┌────────────┐
                    │   User     │
                    └────────────┘
                    /      |      \
            ┌──────┘       │       └──────┐
            ▼              ▼              ▼
   ┌─────────────────┐  ┌──────────┐  ┌─────────────────┐
   │ JobSeekerProfile│  │  Resume  │  │  CompanyProfile │
   └─────────────────┘  └──────────┘  └─────────────────┘
            │              │              │
            ▼              │              ▼
   ┌─────────────────┐     │       ┌─────────────┐
   │ JobSeekerSkill  │     │       │   JobPost   │
   └─────────────────┘     │       └─────────────┘
            │              │              │
            ▼              ▼              ▼
        ┌────────┐    ┌──────────────┐  ┌──────────────┐
        │ Skill  │ ◄──┤ JobApplication│  │ JobPostSkill │
        └────────┘    └──────────────┘  └──────────────┘
                              │
            ┌─────────────────┴─────────────────┐
            ▼                                   ▼
   ┌──────────────┐                    ┌──────────────┐
   │ Notification │                    │  AuditEvent  │
   └──────────────┘                    └──────────────┘
```

Plus: `Invitation`, `JobView`, and chat: `ChatArea` (one per job, one per company for virtual
interns) holds one `ChatThread` per candidate, which holds `ChatThreadMessage` rows.

## Identity & access

| Field              | Purpose                                                          |
| ------------------ | ---------------------------------------------------------------- |
| `User.clerkUserId` | The Clerk-side ID. Mirrored on `user.created` webhook. Unique.   |
| `User.email`       | `citext` (case-insensitive). Unique.                             |
| `User.userType`    | `JOB_SEEKER` / `COMPANY` / `ADMIN`. Drives route gating.         |
| `User.deletedAt`   | Soft delete. Hard-deleted by `retention.workflow.ts` after 30 d. |

`User` has two 1:1 profile rows (`JobSeekerProfile`, `CompanyProfile`) — they exist for the user's `userType`. Look up via `db.user.findUnique({ include: { jobSeekerProfile: true } })`.

## Jobs

| Field               | Purpose                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `JobPost.slug`      | Unique URL slug. Generated from title + random suffix.                                                                                                                   |
| `JobPost.companyId` | FK to `User.id` (the owner).                                                                                                                                             |
| `JobPost.status`    | `DRAFT` / `PENDING_REVIEW` / `PUBLISHED` / `CLOSED` / `ARCHIVED`. Only `PUBLISHED` shows on /jobs.                                                                       |
| `JobPost.embedding` | 1536-dim `vector` for match scoring (width enforced by `lib/ai/embeddings.ts`; `embeddingModel` records the producer). Written by `match-score.workflow` `embedJobPost`. |
| `JobPost.geo`       | PostGIS `geography(Point, 4326)` for radius queries. Optional.                                                                                                           |
| `JobPost.tsv`       | `tsvector` for FTS fallback. Optional — Algolia handles primary search.                                                                                                  |
| `JobPost.deletedAt` | Soft delete.                                                                                                                                                             |

`JobApplication` joins jobseeker × jobPost × resume with a `@@unique([jobPostId, jobSeekerId])` so a user can't apply twice.

## Skills taxonomy

`Skill` is canonical (slug-unique). Seeded by `prisma db seed` (`prisma/seed.ts`) with ~30 starter skills; expand to the full ESCO catalogue (~13k entries) when search relevance demands it.

`JobPostSkill` and `JobSeekerSkill` are join tables with extra columns:

- `JobPostSkill.weight` — 1 (nice-to-have) or 2 (required).
- `JobSeekerSkill.proficiency` 1–5, `JobSeekerSkill.years` integer.

These power the Jaccard skill overlap in `lib/search/ranking.ts`.

## Notifications + invitations

| Model          | Use                                                                                                                                                                                            |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Notification` | In-app feed for jobseeker + company. Polled by TanStack Query every 2 min from the header bell and every 30 s on the list page. Cleared by retention cron (read >6 months or unread >90 days). |
| `Invitation`   | Company → jobseeker invitations. PENDING / ACCEPTED / DECLINED / EXPIRED / REVOKED. Purged 90 d after expiry.                                                                                  |

## Audit log

`AuditEvent` is the immutable trail. Written by `withAudit` on every state change. Never delete rows — retention sets a 1-year TTL via the `retention` workflow.

| Field                 | Notes                                                                               |
| --------------------- | ----------------------------------------------------------------------------------- |
| `actorId`             | FK to User; nulled when the user is hard-deleted (GDPR keeps the audit, drops PII). |
| `action`              | `AuditAction` enum. Add new values via migration.                                   |
| `entity` + `entityId` | Subject of the action.                                                              |
| `before` / `after`    | JSON snapshots. Diff is the truth.                                                  |

## Indexes (defined in `schema.prisma`)

| Index                                            | Purpose                                                                 |
| ------------------------------------------------ | ----------------------------------------------------------------------- |
| `User: [userType, deletedAt]`                    | Fast filter for jobseekers / companies / admins, skipping soft-deleted. |
| `JobPost: [companyId, status, deletedAt]`        | Company dashboard listing.                                              |
| `JobPost: [status, publishedAt desc]`            | Public /jobs feed.                                                      |
| `JobPost: [industry, status]`                    | Industry-faceted browse.                                                |
| `JobApplication: [jobSeekerId, appliedAt desc]`  | Jobseeker applications list.                                            |
| `JobApplication: [jobPostId, status]`            | Company applicants list.                                                |
| `JobView: [jobPostId, createdAt]`                | Per-JD analytics.                                                       |
| `Notification: [userId, readAt, createdAt desc]` | Notifications feed; the readAt-in-key lets us pull unread fast.         |
| `AuditEvent: [actorId, createdAt desc]`          | "What did user X do?"                                                   |
| `AuditEvent: [entity, entityId]`                 | "Who touched this thing?"                                               |

Manual indexes for vector / FTS columns are added via raw SQL migrations:

```sql
-- HNSW for cosine ANN search on resume × job_post
CREATE INDEX IF NOT EXISTS job_posts_embedding_hnsw
  ON job_posts USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS resumes_embedding_hnsw
  ON resumes USING hnsw (embedding vector_cosine_ops);

-- GIN for tsvector FTS fallback
CREATE INDEX IF NOT EXISTS job_posts_tsv_gin
  ON job_posts USING gin (tsv);

-- GIN trigram for fuzzy title search
CREATE INDEX IF NOT EXISTS job_posts_title_trgm
  ON job_posts USING gin (title gin_trgm_ops);

-- Geo
CREATE INDEX IF NOT EXISTS job_posts_geo_gist
  ON job_posts USING gist (geo);
```

Drop these into a Prisma migration (`prisma/migrations/<ts>_search_indexes/migration.sql`) once the schema is stable.

Partial unique indexes are raw SQL too, because the Prisma schema cannot express them. One of them,
`notifications_unread_chat_message_unique` on `notifications ("userId", payload->>'chatAreaId') WHERE
kind = 'CHAT_MESSAGE' AND "readAt" IS NULL`, keeps one unread chat-message notification per person
per chat area; `sendChatMessage` writes against it with `INSERT ... ON CONFLICT`. Its thread-era
twin, `notifications_unread_chat_thread_unique` on `payload->>'chatThreadId'`, does the same per
private thread (see Private chat threads below).

## Raw SQL escape hatches

Prisma's `Unsupported()` types can't be set via the client; use tagged-template raw SQL:

```ts
const vectorLiteral = `[${embedding.join(',')}]`;
await db.$executeRaw`
  UPDATE resumes SET embedding = ${vectorLiteral}::vector WHERE id = ${id}::uuid
`;
```

```ts
// Cosine similarity
const result = await db.$queryRaw<{ score: number }[]>`
  SELECT 1 - (r.embedding <=> j.embedding) AS score
  FROM resumes r, job_posts j
  WHERE r.id = ${resumeId}::uuid AND j.id = ${jobId}::uuid
`;
```

Use the tagged-template form (`db.$queryRaw`...`) for parameter safety. Never concatenate strings.

## Migrations

```bash
bun run prisma:migrate -- --name <descriptive_name>
```

Migrations are committed under `prisma/migrations/`. CI runs `bunx prisma validate` on every PR.

Production migrations: `bun run prisma:deploy` is invoked by Vercel before promoting a deploy. Configure that hook via Vercel project settings → **Settings → Build & Development → Build Command** override only if you need the migration to run pre-build. The default is to run migrations manually before promotion.

## Soft deletes

Models with `deletedAt`:

- `User`
- `JobPost`
- `Resume`

Convention: queries always filter `deletedAt: null` unless explicitly fetching soft-deleted rows for admin / compliance reasons. The `retention` workflow hard-deletes after 30 days.

## Retention

`retention.workflow.ts` runs daily at 02:00 UTC. See [COMPLIANCE.md](./COMPLIANCE.md) for the data-retention contract.

## Data flow for AI features

```
Resume uploaded ──> resume-parse.workflow
                     │
                     ├──> parsedJson (Jsonb)
                     └──> embedding   (pgvector 1536)

Job posted ──> post-job Server Action
                  ├──> JD skill extraction (Haiku → JobPostSkill rows)
                  └──> [TODO Week 8] embed JD via match-score workflow

Application submitted ──> match-score.workflow
                            └──> JobApplication.matchScore (Float)
```

The match badge on `/jobs/[slug]` reads `matchScore` from the application row or computes `1 - (resume.embedding <=> jobPost.embedding)` inline if both embeddings exist but no application yet.

## Backups + DR

Neon takes daily snapshots automatically; Point-in-Time Recovery (PITR) is included on the Scale plan. Test the DR drill once per quarter:

1. Spin a new Neon branch from a 4-hour-old PITR snapshot.
2. Point a staging Vercel preview at it.
3. Hit `/api/v1/health` + run the Playwright smoke.
4. Tear down.

Target: full restore in < 4 h.

**Production restore (real incident, not a drill).** The drill above validates the mechanism against a throwaway staging preview; an actual production restore promotes the recovered branch instead of tearing it down:

1. Identify the target recovery point (Neon console → Branches → your production branch → "Restore" gives a timestamp picker, backed by PITR).
2. Create the restored branch — Neon does this as a new branch, it does **not** overwrite the live one. Confirm row counts / spot-check recent rows look right before going further.
3. In Vercel → Project → Settings → Environment Variables, point `DATABASE_URL` and `DATABASE_URL_UNPOOLED` at the restored branch's connection strings (Neon Marketplace integration usually does this for you if you promote the branch to primary from the Neon side instead — prefer that path when available, it's one click instead of four env vars).
4. Redeploy production so functions pick up the new connection strings.
5. Hit `/api/v1/health` and run the Playwright smoke suite before announcing recovery.
6. Keep the pre-incident branch around (don't delete) until the postmortem is filed — it's your forensic copy of the bad state.

## Tenancy invariants

These are the contracts that protect against IDOR. Code reviews must enforce them.

| Resource           | Who can read                                     | Who can write                             |
| ------------------ | ------------------------------------------------ | ----------------------------------------- |
| `User.id`          | self + admin                                     | self + admin                              |
| `JobSeekerProfile` | self; `visibility: PUBLIC` profiles are listable | self                                      |
| `CompanyProfile`   | anyone (public)                                  | the owning user                           |
| `JobPost`          | anyone if `status: PUBLISHED && deletedAt: null` | the owning company                        |
| `JobApplication`   | the jobseeker + the company that owns the job    | jobseeker creates; company changes status |
| `Resume`           | self; visible to companies through applications  | self                                      |
| `Notification`     | self                                             | system writes; self marks read            |
| `AuditEvent`       | admin only                                       | system writes (immutable)                 |

Every controller that reads or writes from these tables must include the right `where` clause. Never use `findUnique({ where: { id } })` for a resource that has a tenancy boundary — use `findFirst({ where: { id, ownerId: user.id } })`.

## Columns added in the 2026-10-10 hardening pass

All expand-only (nullable or defaulted) so the previous build keeps working while they apply.

| Column                                                                       | Why                                                                                                                                                                                |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users.digestOptIn` (default `false`), `digestOptInAt`                       | Explicit, withdrawable consent for the daily digest. Replaces inferring consent from `consentJson`. Partial index `users_digest_optin_eligibility_idx` backs the eligibility scan. |
| `resumes.embeddingModel`, `job_posts.embeddingModel`                         | Which model produced each vector; vectors from different models are not comparable.                                                                                                |
| `job_applications.matchModel`, `matchScoredAt`                               | Provenance of the recruiter-visible match score.                                                                                                                                   |
| `job_posts.salaryPeriod` (`SalaryPeriod`, default `YEAR`), `locationCountry` | What the pay range is per, and the ISO country Google's JobPosting markup requires.                                                                                                |

| `job_reports` (new table) | User reports of postings (`SCAM`/`DISCRIMINATORY`/`MISLEADING`/`DUPLICATE`/`OTHER`), one per (job, reporter), resolved by an admin. `reporterId` is SET NULL on user erasure; `resolvedBy` is deliberately not a foreign key. |

`resumes.parsedJson` carries `_source`: `'model'`, `'heuristic'` (regex fallback — re-parsed by the sweep) or `'profile'` (generated from the profile).

## Company verification review columns

Migration `20261114120000_company_verification_review`. Expand-only: both columns are nullable.

| Column                             | Why                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `company_profiles.rejectionReason` | The reason an admin must give to reject a company (`verifyCompany`) or revoke a verified one (`revokeCompanyVerification`, `resolveJobReport`). Shown to the company on `/employer-setup` while rejected, and sent by email. Kept when the company resubmits (`updateCompanyProfile` on a `REJECTED` profile sets `PENDING`) so the admin queue can show "Previously rejected"; replaced by the next rejection and cleared on verification. |
| `company_profiles.reviewedAt`      | When an admin last decided. Kept through a resubmission.                                                                                                                                                                                                                                                                                                                                                                                    |

`verifyCompany` writes only `WHERE verificationStatus = 'PENDING'` and the `updatedAt` the admin's queue showed. Prisma bumps `@updatedAt` on every write, so a stale admin tab cannot flip a decided company or approve details edited, or rejected and resubmitted, after it loaded. A revocation writes only `WHERE verificationStatus = 'VERIFIED'` (plus the loaded `updatedAt` from the admin list), audited as `COMPANY_VERIFICATION_REVOKED` (migration `20261129120000_audit_action_company_verification_revoked`).

## Email and chat notification migrations (2026-12-02)

- `20261202120000_complaint_switches_digest_off`: data only. A spam complaint now switches the
  digest off instead of suppressing the address, so rows suppressed with reason `COMPLAINED` get
  `digestOptIn = false` and their suppression cleared. Re-running it matches no rows.
- `20261202120100_notification_kind_chat_message`: `NotificationKind += CHAT_MESSAGE`, one value per
  migration.
- `20261202120200_notifications_unread_chat_message_unique`: the partial unique index described
  under Indexes. It names the new enum value, so it cannot share the previous migration's
  transaction.

## Private chat threads (2026-12-02)

A job chat becomes one private conversation between the company and each candidate. The change
ships in three deploys, so old code, stale previews (which share the production database and never
run migrations) and new code never share a table:

| Deploy              | Migration                                                                                                  | Code                                                            |
| ------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 1, expand           | `20261202130000_chat_threads`: new tables, index, function. `20261202130100_chat_threads_backfill` runs it | none reads the new tables; `leaveChat` marks the thread as left |
| 2, switch           | runs the backfill again to catch up                                                                        | every chat read and write uses threads                          |
| 3, contract (owner) | freeze, final backfill, guarded check, drop the shared rooms                                               | none                                                            |

| Table                  | Use                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chat_threads`         | One row per (`chatAreaId`, `candidateId`), unique. The two parties are the area's company and the candidate; no column can name a third reader. `candidateLeftAt` records leaving. `lastMessageAt` and `lastFromCandidate` sort the company's per-job inbox. `backfilledAt` belongs to the migration: deploy 2 drops it from the Prisma schema and deploy 3 drops the column. |
| `chat_thread_messages` | A message in one thread. `broadcastId` is shared by every copy of one company message sent to all open threads of an area, unique per thread. A copied room-wide message keeps its old id there.                                                                                                                                                                              |

`chat_threads_backfill()` returns `(threads_added, copies_added, unplaced)`. It creates a thread for
every candidate who holds a seat or ever posted in a room. A candidate without a seat gets
`candidateLeftAt` only if they left: `leaveChat` writes a `CHAT_PARTICIPANT_REMOVED` audit row on
the `chat_area` in the transaction that deletes the seat, and that row is the evidence. Rejection
and withdrawal write no such row, so they mark nothing (the stage closes the thread), and neither
does being re-shortlisted without regaining a seat. Every thread it makes gets `backfilledAt`. Only
the catch-up migration also writes it, for threads that leaving made. With `reconcile_departures =>
true`, it also keeps "left" true to the rooms since an earlier run: it marks a thread whose
candidate left since, and clears the mark of one who holds a seat again. A thread that thread code
has written to is left alone. Seats are true only while room-era code serves, so only the deploy 1
and deploy 2 migrations pass `true`. Every other call, checks and the deploy 3 run included, takes
the default `false`. It moves each candidate message into its thread under the same id, and copies
each company message into every thread whose candidate could read it: seated, or posted after it. It
moves the sort keys forward, rewrites chat notifications to carry the reader's `chatThreadId` and
`areaId`, and drops `chatAreaId` from a chat notification whose reader has no thread there.
`unplaced` counts room messages with no copy in any thread: company posts nobody left can be shown,
which deploy 3 deletes. A rerun adds nothing. No run deletes anything, and the only update to a
thread besides its sort keys is its departure mark.

Each migration starts with `SET LOCAL lock_timeout = '5s'`. Prisma runs a migration file as one
transaction, so a deploy that cannot get its locks fails without leaving partial work. Recover with
`bunx prisma migrate resolve --rolled-back <name>` and redeploy. Until then every later production
deploy is blocked. Do not deploy a chat migration around 02:00 UTC, when retention hard-deletes
users: the two can deadlock, and one of them fails.

Creating the tables locks `users`, `chat_areas` and `notifications` for moments. The copy runs in the
next migration, and blocks notification writes only from its last two steps to its commit: 145 ms at
10,000 company messages and 2.2 s at 50,000, on a busy local Postgres. Do not add work after that
lock that grows with the messages.

Deploy 2 removed `ChatParticipant`, `ChatMessage` and `backfilledAt` from the Prisma schema, so no
code can read them. The tables and the column stay until deploy 3, so a `prisma migrate dev` diff
proposes dropping them: hand-remove those DROPs.

The old build keeps serving while deploy 2 builds, after its migration has run. A later migration,
`20261203170000_chat_threads_stragglers`, copies what that build wrote, and anything a stale preview
wrote to a room since. The function decides who could read a room post from seats, and nothing keeps
seats up to date after the switch. So the migration sets aside, for its own run, the seats of
candidates whose chat is closed now (left, out of the job's process, or not subscribed as an intern),
and puts them back. Such a candidate also misses a late post sent while they were still in, because a
seat cannot say when it ended. Do not call the function by itself after the switch: it would copy a
late room post to a candidate rejected since. Deploy 3 must set those seats aside the same way.

Thread code serves while this migration runs. Sends, leave and reopen in a thread that receives a late
post wait from the copy's sort-key step to its commit (3.4 s at 10,000 company messages on a local
Postgres), and a deadlock with a message to everyone is possible. The migration retries the copy up to
six times on a deadlock or lock timeout, each try undone first, so it fails only if all six do.

After deploy 2, roll forward only. The build before it reads the shared rooms by seats frozen at the
switch, so a rollback would reopen a room to everyone rejected, withdrawn or departed since.

This check only reads, and must return 0:

```sql
SELECT count(*) FROM chat_thread_messages m
  JOIN chat_threads t ON t.id = m."threadId" JOIN chat_areas a ON a.id = t."chatAreaId"
 WHERE m."senderId" NOT IN (t."candidateId", a."companyId");
```
