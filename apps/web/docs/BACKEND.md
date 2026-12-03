# Backend

Server Actions, Route Handlers, audit log, workflows. Everything that runs on Fluid Compute.

## What lives where

| Surface                                      | Use it for                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Server Components**                        | Read paths on Server-Component-rendered pages. Direct Prisma queries; no HTTP indirection. |
| **Server Actions** (`app/actions/*.ts`)      | Mutations triggered by forms or client components. Default mutation path.                  |
| **Route Handlers** (`app/api/v1/*/route.ts`) | Public HTTP surface: webhooks, cron triggers, future mobile API, JSON responses.           |
| **Workflows** (`workflows/*.workflow.ts`)    | Multi-step or > 30 s operations. Durable, retried, idempotent.                             |

If you're writing a button-click POST from a Client Component → use a Server Action. If you're writing a webhook receiver → Route Handler. If the operation involves AI or file processing → Workflow.

## Server Action contract

Every Server Action follows this six-step shape:

```ts
'use server';

import { updateTag } from 'next/cache';
import { headers } from 'next/headers';
import { z } from 'zod';
import { requireRole, AuthError } from '@/lib/auth';
import { db } from '@/lib/db';
import { someLimit } from '@/lib/ratelimit';
import { withAudit } from '@/lib/audit';
import { tags } from '@/lib/cache';

const Input = z.object({ ... });

export async function doThing(input: z.infer<typeof Input>): Promise<R> {
  // 1. Auth
  const user = await requireRole('JOB_SEEKER');

  // 2. Rate limit
  const rl = await someLimit(user.id);
  if (!rl.success) throw new Error('rate limit');

  // 3. Validate
  const parsed = Input.parse(input);

  // 4. Tenancy / ownership
  const target = await db.thing.findFirst({ where: { id: parsed.id, userId: user.id } });
  if (!target) throw new AuthError('FORBIDDEN');

  // 5. Mutate inside withAudit
  const h = await headers();
  const ctx = { actorId: user.id, ip: h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null, ua: h.get('user-agent') ?? null };

  const result = await withAudit(
    ctx,
    { action: 'X_HAPPENED', entity: 'thing', entityId: target.id, after: (r) => ({ id: r.id }) },
    (tx) => tx.thing.update({ where: { id: target.id }, data: { ... } }),
  );

  // 6. Invalidate
  updateTag(tags.user(user.id));
  return result;
}
```

Skipping any step is a bug. See `app/actions/apply.ts` for a complete example with BotID + email + workflow trigger.

## Application deadlines

`applicationDeadline` is a calendar date stored at UTC midnight. Applications stay open through
that whole day (UTC), so "Apply by Nov 14" closes at the start of Nov 15. Every check goes
through [`lib/jobs/deadline.ts`](../lib/jobs/deadline.ts): `applicationsClosed()` for a row in
hand, `openDeadlineWhere()` for a Prisma filter, and `openDeadlineCutoff()` for raw SQL
(`"applicationDeadline" > cutoff`, as the Matches query uses). Do not compare `applicationDeadline` with
`new Date()` directly; that closes a job a full day early, which is the bug this module fixed.

## Route Handler patterns

### Cron

```ts
import { NextResponse } from 'next/server';

// Route handlers are dynamic by default under cacheComponents — no segment
// config needed (the legacy `export const dynamic = 'force-dynamic'` is now
// disallowed and was removed from every route).
export const maxDuration = 300;

export async function GET(req: Request) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const summary = await runWorkflow();
  return NextResponse.json({ ok: true, at: new Date().toISOString(), ...summary });
}
```

Crons are configured in `vercel.ts`. The auth header check is enforced in every cron route — Vercel injects `CRON_SECRET` automatically on the cron-invoked request.

### Webhook

Always verify signatures with `svix`:

```ts
import { Webhook } from 'svix';
import { headers } from 'next/headers';

const headerPayload = await headers();
const svixId = headerPayload.get('svix-id');
const svixTimestamp = headerPayload.get('svix-timestamp');
const svixSignature = headerPayload.get('svix-signature');
if (!svixId || !svixTimestamp || !svixSignature)
  return new Response('missing svix headers', { status: 400 });

const body = await req.text();
const evt = new Webhook(secret).verify(body, {
  'svix-id': svixId,
  'svix-timestamp': svixTimestamp,
  'svix-signature': svixSignature,
});
```

Clerk + Resend both use svix. Other providers — adapt accordingly; never accept an unverified webhook.

### Mobile / JSON API

`app/api/v1/*` is the stable HTTP surface. Versioned (`/v1`) so a future v2 can ship alongside without breaking mobile clients.

- Always return JSON with a stable shape.
- Auth via `currentUser()` from `lib/auth.ts`.
- Rate limit with the appropriate `*Limit` from `lib/ratelimit.ts`.
- Return `{ error: '<machine-code>' }` on failure; never leak stack traces.

## Audit log

Every mutation that touches user data writes an `AuditEvent`. The `withAudit` helper enforces this:

```ts
await withAudit(
  { actorId, ip, ua },
  {
    action: 'APPLICATION_STATUS_CHANGED',
    entity: 'job_application',
    entityId: applicationId,
    before: { status: previousStatus },
    after: (r) => ({ status: r.status }),
  },
  async (tx) => tx.jobApplication.update({ ... }),
);
```

The mutation and the audit row are written in the same transaction — if either fails, both roll back.

A step that owns its own audit row and runs inside another action's transaction calls `recordAudit(tx, ctx, meta)` instead, so the row still lands in that transaction. The company revocation in `app/actions/admin.ts` does this, because it runs alone and inside a job-report resolution.

**Adding a new `AuditAction`**: add the enum value in `prisma/schema.prisma`, run `bunx prisma migrate dev`, then use it. Don't add free-form action strings; the enum is a forcing function for naming consistency.

## Workflows

`workflows/*.workflow.ts` are plain async functions. Each is invoked off the response path via Next's `after()` (from the apply Server Action + upload route) or directly from a Cron Route Handler (digest, retention) today; once the Vercel Workflow DevKit is enabled on the account, they become first-class durable steps with automatic retries. They're written idempotent so that upgrade is a drop-in.

Pattern:

```ts
// workflows/foo.workflow.ts
export type FooInput = { x: string };

export async function runFoo(input: FooInput): Promise<FooResult> {
  // 1. Idempotency check
  const existing = await db.foo.findUnique({ where: { id: input.x } });
  if (existing?.completedAt) return existing;

  // 2. Steps (each is itself idempotent)
  const step1 = await db.foo.update({ ... });
  const step2 = await callExternal(...);

  // 3. Final write
  return db.foo.update({ where: { id: step1.id }, data: { completedAt: new Date() } });
}
```

Idempotency is the contract. The workflow can be invoked twice (retry, manual rerun) and produce the same final state.

## Prisma client

Singleton in `lib/db.ts`. Reuse across Fluid Compute invocations to avoid connection-pool exhaustion. Do not `new PrismaClient()` anywhere else.

**Query patterns:**

- Reads in Server Components: `db.thing.findUnique(...)` directly.
- Writes anywhere: through `withAudit` so the audit row lands too.
- Raw SQL for pgvector / PostGIS: `db.$executeRaw` and `db.$queryRaw` with tagged templates (never string concatenation).
- Transactions: `db.$transaction(async (tx) => { ... })`. `withAudit` uses this internally.

**Tenancy**: every controller that takes an ID from the URL or body must check ownership:

```ts
const job = await db.jobPost.findFirst({
  where: { id: jobId, companyId: user.id, deletedAt: null },
});
if (!job) throw new AuthError('FORBIDDEN');
```

Never trust the URL. See `app/actions/update-applicant-status.ts` for the canonical example.

## Email sends

Two kinds:

- **Transactional** (apply confirm, status change, company verification): `await sendEmail(...)` from `lib/email/resend.ts`, inside `after()`. Best-effort: the catch logs the failure and reports it to Sentry, so the user-facing path never fails because of email. A status email carries the idempotency key `status/<applicationId>/<status>/<changedAt>`, so a retried send of the same change reaches the candidate once. The change's timestamp is part of the key because Resend drops a reused key for 24 hours: keyed on the status alone, a rejection made again after a restore would be swallowed and the candidate's last email would say Shortlisted.
- **Bulk** (daily digest): batched in a workflow. One send per user per UTC day: the Resend idempotency key `digest/<userId>/<date>` drops a repeat when a crashed run is re-run before its watermark was stamped. If the re-run builds a different job list, Resend answers `invalid_idempotent_request` (409), which the digest counts as sent. Digest sends are spaced 200 ms apart (5 a second), half of Resend's default limit of 10 requests a second per team, which the transactional mail shares; the SDK does not retry a 429.

The Resend SDK does not throw on an API failure; it resolves with `{ data: null, error }`. `sendEmail` is the only way to send: it throws on `error`, except `invalid_idempotent_request` (the key was already used, so the email already went out). The raw client is not exported.

A status change always creates the in-app notification, but it emails only for a forward move into shortlisted, interview, offer or hired, for a rejection, and for any move away from an offer, a hire or a rejection, so the candidate's last email never states an outcome that was taken back (`emailsCandidate` in `lib/applications/transitions.ts`). VIEWED and other backward corrections stay in-app. A rejection uses the `notSelected` template, not the generic status line.

Templates live in `lib/email/templates.ts` as functions returning `{ subject, text, html }`. Plain HTML + text for V1; upgrade to React Email components if the digest gets richer.

A hard bounce suppresses the address: the Resend webhook sets `User.emailSuppressedAt`, the daily digest filters those rows out at the query level, and `isEmailSuppressed()` (from `lib/email/resend.ts`) guards transactional sends. The Clerk webhook clears the suppression when the primary email changes, and `/jobseeker/applications` tells a suppressed candidate that interview, offer and status emails are paused and how to change the address. A spam complaint does not suppress the address: it switches `digestOptIn` off, like the one-click unsubscribe, and writes a `CONSENT_UPDATED` audit row with `via: 'spam-complaint'`.

Chat messages notify in-app only. Every message tells the thread's other party, and a message to everyone tells each candidate about their own thread, with a `CHAT_MESSAGE` notification that opens it, at most one unread row per person per thread (partial unique index `notifications_unread_chat_thread_unique`; `notifyChatMessage` bumps the row with `INSERT ... ON CONFLICT`). The payload is `{ chatThreadId, areaId, message }` and never carries message text. The write runs after the message is stored and a failure is logged, so a sender never retries a posted message. Company followers get no notification when a role is published.

## File uploads

Two Vercel Blob stores, split by sensitivity (`lib/storage/blob.ts`): a **private** one for résumés and
generated CVs, a **public** one for company logos. Nothing personal is ever written with public access.

Résumé flow (browser upload, because the platform body limit is ~4.5 MB and résumés may be 5 MB):

1. Browser calls `upload()` with `access: 'private'`; the SDK posts to `/api/v1/uploads/sign`.
2. The route verifies the session and role, asserts the path is under `resumes/<userId>/`, and returns a
   scoped token: allowed content types (PDF, .docx), max size, **`addRandomSuffix`**.
3. The browser uploads straight to the store.
4. The `registerResume` Server Action then **names** the object: `verifyStoredBlob` pins the host to our
   store, pins the prefix, and confirms existence through the SDK. The row stores the _store's_ URL,
   type and size — never the request's. A disallowed or oversized object is deleted, not just refused,
   and so is the object when its row cannot be written (`uploadResumeDirect` does the same). The
   browser falls back to `uploadResumeDirect` only when `upload()` itself failed, never after the
   file is stored, so a failed registration cannot leave a second copy behind.
5. `resume-parse.workflow.ts` runs in `after()`: reads the bytes **through the SDK** (not `fetch`),
   magic-byte checks them, extracts text under budgets (`lib/resume/extract-text.ts`), parses, embeds.

`uploadResumeDirect` is the server-side alternative for small files; `uploadLogoDirect` is the only
logo path (≤ 2 MB). In **production** neither falls back to inline `data:` storage — with no store
configured they return an expected failure. (`data:` locators remain for local development only.)

Reading: résumés are served only by `GET /api/v1/resumes/[id]/file` (owner, or a company with a live
application that used it while the owner's account exists), as an attachment. The storage locator never leaves the server.

Deleting: a résumé no application references is erased (file, then row) immediately; otherwise it is
hidden from its owner and removed by the retention sweep once the applications are gone. If the store
refuses the file delete, the row stays hidden and the sweep retries it. Account erasure also removes
files before rows. `submitApplication` re-reads the résumé `FOR SHARE` inside its transaction, so a
delete either waits for the application and keeps the file, or the apply sees the deletion and refuses.

Magic-byte check (`file-type`) rejects mime mismatches — declared `application/pdf` but the bytes are a
JPEG → soft-delete the row and abort. Legacy `.doc` (reported as `application/x-cfb`) is not accepted.

## Error handling

- **Server Actions**: _expected_ failures (validation, rate limit, a passed deadline, a refused transition) **return** an `ActionResult` — a thrown message is replaced by React's redaction paragraph in production. Unexpected ones (auth, DB) throw. See `lib/action-result.ts`. On the client, `errorMessage(err, fallback)` shows the fallback instead of that paragraph when something still throws. A retry that finds its own earlier write is a success, not a failure: `submitApplication` returns `succeed('already-applied')` so the apply form can say the first attempt was received.
- **Route Handlers**: return `NextResponse.json({ error: 'machine-code', detail: dev-only }, { status: 4xx | 5xx })`.
- **Workflows**: throw. Workflow retries handle transient errors; deterministic errors (mime mismatch, missing row) should not retry — they raise + log.
- **AuthError**: thrown by `requireUser` / `requireRole` / `requireSelfOrAdmin`. Caught at the route or layout level (which redirects to `/sign-in`).

## Logging

Use `lib/observability/logger.ts`. Never `console.log` request bodies — the logger redacts; raw console doesn't.

```ts
import { logger } from '@/lib/observability/logger';

logger.info({ applicationId, userId }, 'application submitted');
logger.warn({ err, userId }, 'email send failed (non-blocking)');
logger.error({ err, jobId }, 'reindex failed');
```

Object first, message second — pino conventions.

## Tests

- Server Actions: integration test via Vitest + a Postgres test branch (Neon's preview branching).
- Route Handlers: hit them with `request.get(...)` in Playwright; verify shape with Zod.
- Workflows: unit test the function directly with a fixture DB.

See [TESTING.md](./TESTING.md) for the full layout.
