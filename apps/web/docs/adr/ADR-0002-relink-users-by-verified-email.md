---
status: accepted
date: 2026-12-09
---

# ADR-0002: Relink a returning user's row by verified email

## Context and Problem Statement

Joblify is moving from a Clerk development instance to a production instance on joblify.work. The
two instances keep separate user pools, so everyone who signs up again on production gets a new
Clerk user ID. Their `users` row keeps the old ID and their email, and `users.email` is unique among
active rows. Creating a row for the new ID then fails, `currentUser()` returns null, and gated pages
send the person back to sign-in in a loop. The webhook upsert fails on the same index. Without a
change, every existing account is locked out at the switch.

## Considered Options

- Move the existing row to the new Clerk ID when the new account's email is verified and the old
  Clerk ID no longer exists in this instance (chosen).
- Soft-delete every existing row at the switch and let people start over: frees the emails, but
  people lose their profile, applications and résumés.
- Import the development users into production through Clerk's API, then remap `clerkUserId` by
  email in one script: passwords cannot be exported, so people still reset them, and the remap has
  to run in the window between import and first sign-in.
- Match on email alone: anyone who could get a Clerk account showing someone else's address, even
  unverified, would take over that person's row.

## Decision Outcome

`claimOrphanedUser` (`lib/claim-orphaned-user.ts`) runs where a row would be created: in
`provisionFromClerk` after the create fails, and in the Clerk webhook when no row is mirrored for the
new ID. It moves the active row with that email to the new Clerk ID only when:

1. the address it mirrors is verified in Clerk, and
2. Clerk returns 404 for the row's old Clerk ID in the current instance. A live old account (an
   email change the webhook missed, say) or any other lookup error claims nothing.

The update matches on the row ID and the old Clerk ID, so sign-in and the webhook can both run it and
end on the same row. Each claim logs a warning with the row ID and both Clerk IDs, and no email.

## Consequences

- People who already had an account keep it after the switch, provided their email is verified.
  Google sign-ins count as verified. A person whose email is unverified loops as before until they
  verify it.
- The rule stays after the switch. A row whose Clerk account was deleted without the `user.deleted`
  webhook landing can be revived by whoever signs up again with that verified email. That is the
  same mailbox owner, so the data goes back to its owner, but it is a revival rather than a fresh
  start.
- One Clerk Backend API call runs on this path. It happens only when a create fails or a new ID has
  no row, not on ordinary sign-ins.

## Confirmation

`tests/unit/claim-orphaned-user.test.ts` covers each guard: an unverified email, a live old account
and a non-404 error each claim nothing, and a verified orphan is claimed with the guarded update.
`tests/unit/claim-orphaned-user.db.test.ts` runs against Postgres with the real partial unique index:
the citext match, a soft-deleted row left alone, a second claim that changes nothing, and two racing
first sign-ins that both get the old row. The new cases in `auth.test.ts` and `webhooks-clerk.test.ts`
cover both callers. After the switch, the `orphaned user claimed by a new clerk id` warnings in the
logs show each relink.
