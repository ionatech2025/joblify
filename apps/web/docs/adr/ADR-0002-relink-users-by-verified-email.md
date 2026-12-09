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

1. `CLERK_ORPHAN_CLAIM_UNTIL` holds an ISO date-time that has not passed yet, and
   `CLERK_SECRET_KEY` is a live key (`sk_live_`), so a test or missing key claims nothing. An unset,
   empty, unparseable or past value turns the claim off. Only the Production environment sets the
   window. Previews keep the development Clerk keys but share the production database, so a
   preview sign-in would otherwise move a production row to a development ID, and the next
   production sign-in would move it back.
2. The address it mirrors is verified in Clerk.
3. Clerk answers the lookup of the row's old Clerk ID with status 404 and an error whose code is
   `resource_not_found`. A live old account (an email change the webhook missed, say) claims
   nothing. So does a 404 without that code, such as a gateway page or `route_not_found`, and so
   does any other lookup error.

The update matches on the row ID and the old Clerk ID, so sign-in and the webhook can both run it and
end on the same row. Each claim logs a warning with the row ID and both Clerk IDs, and no email.

## Consequences

- People who already had an account keep it after the switch, provided their email is verified and
  they return before `CLERK_ORPHAN_CLAIM_UNTIL`. Google sign-ins count as verified. A person whose
  email is unverified loops as before until they verify it.
- The claim ends at `CLERK_ORPHAN_CLAIM_UNTIL`. A person who first returns after that loops at
  sign-in as before, until the owner relinks their row by hand or sets a new date. Inside the window,
  a row whose Clerk account was deleted without the `user.deleted` webhook landing can be revived by
  whoever signs up again with that verified email. That is the same mailbox owner, so the data goes
  back to its owner, but it is a revival rather than a fresh start.
- Previews never claim. Once a row holds its production Clerk ID, its owner cannot sign in to a
  preview with their development account, because the create collides on the email and nothing
  relinks it.
- One Clerk Backend API call runs on this path. It happens only when a create fails or a new ID has
  no row, not on ordinary sign-ins.

## Confirmation

`tests/unit/claim-orphaned-user.test.ts` covers each guard. An unset, empty, unparseable, non-ISO or
past `CLERK_ORPHAN_CLAIM_UNTIL` claims nothing. So do an unverified email, a live old account, a 404
with no Clerk errors, a 404 with `route_not_found`, and any other error. A verified orphan inside the
window is claimed with the guarded update. `tests/unit/claim-orphaned-user.db.test.ts` opens the
window and runs against Postgres with the real partial unique index: the citext match, a
soft-deleted row left alone, a second claim that changes nothing, and two racing first sign-ins that
both get the old row. The new cases in `auth.test.ts` and `webhooks-clerk.test.ts` cover both
callers. Only a `verified` status claims, and `transferable`, `failed`, `expired`, null and missing
verifications do not. `currentUser()` reads the primary address rather than the first, and the
webhook does not claim for a Clerk ID that already has a row. After the switch, the `orphaned user
claimed by a new clerk id` warnings in the logs show each relink, and none appear after
`CLERK_ORPHAN_CLAIM_UNTIL`.
