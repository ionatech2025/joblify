---
status: accepted
date: 2026-12-02
---

# ADR-0001: One private chat thread per candidate

## Context and Problem Statement

A job chat was one room per job, shared by the company and every shortlisted candidate. Candidates
saw each other only as "Candidate", but every candidate still read everything the company told the
others. The owner decided that a job chat becomes one private conversation between the company and
each candidate. Production applies migrations on deploy, and preview deployments use the same
database without running them, so the change has to keep old code working until it merges.

## Considered Options

- A thread table beside the rooms, filled by a backfill that runs once per deploy (chosen).
- A thread as a `ChatArea` row with a `candidateId`: old code would read thread rows as rooms and
  seat candidates into someone else's thread.
- Messages on `JobApplication`, with access derived from status: no home for virtual-intern
  conversations, and a removed job's REJECTED status would hide its safety warning.
- One room-level broadcast merged into each thread when read: needs per-candidate visibility windows
  that nothing records.

## Decision Outcome

New tables `chat_threads` (unique per area and candidate) and `chat_thread_messages`. A thread's
only parties are the area's company and its candidate. Privacy is decided when a message is written:
a company broadcast is copied into each thread open at that moment, so read access never needs to be
revoked. Virtual-intern cohorts become private threads too.

Three deploys: expand (tables, index and `chat_threads_backfill()`, run once), switch (all chat code
on threads, backfill again), and contract (freeze, final backfill, guarded check, drop the rooms),
which deletes data and merges only on the owner's word. A small release after the switch copies what
the old build wrote while the switch deployed, with the seats of candidates closed since set aside
for that run.

## Consequences

- Good: no table can name a third reader, seats and the stale-seat cleanup go away with the switch,
  and a removed job's thread keeps its safety warning.
- Good: old code, stale previews and new code never share a table, and every migration converges
  when rerun.
- Bad: a candidate shortlisted later does not see broadcasts sent before their thread existed.
- Bad: company posts in rooms where no candidate can be shown them (`unplaced`) are deleted at the
  contract deploy; the Neon snapshot keeps them.
- Neutral: one stored copy of each broadcast per thread.
- Neutral: whether a thread is open is worked out on each read and send from the application, the
  job, the company and the subscription. Nothing writes chat access when those change.
- Bad: the switch cannot be rolled back. The earlier build reads the rooms by seats frozen at the
  switch, so people rejected or departed since would be back in them. Fix forward.
- Bad: between the switch and the contract deploy the Prisma schema does not name the room tables
  the database still holds, so a generated migration proposes dropping them.

## Confirmation

`tests/unit/chat-threads-backfill.db.test.ts` runs the function on seeded rooms: exact threads and
messages per candidate, a rerun adds nothing, and no thread message comes from anyone but the
thread's two parties. `chat-threads-privacy.db.test.tsx` tries every user on every
thread across the read gate, the poll, the pages and the actions, and `chat-thread-gates.test.ts`
is the table of closing reasons. The read-only production check is in `docs/DATABASE.md`, Private
chat threads.
