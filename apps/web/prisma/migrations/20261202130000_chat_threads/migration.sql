-- Private chat threads, step 1 of 3 (expand). A thread is one conversation
-- between a chat area's company and one candidate. This migration only adds:
-- two tables, an index on notifications and chat_threads_backfill(). The next
-- migration runs the backfill, in its own transaction, so the locks creating
-- these takes on users, chat_areas and notifications are gone before any data
-- is copied. No existing table gains a column, so a preview built
-- before this migration (previews share the production database and never run
-- migrations) keeps working, and the build still serving during the deploy
-- never reads the new tables.
--
-- Every statement converges when rerun (IF NOT EXISTS, CREATE OR REPLACE,
-- ON CONFLICT DO NOTHING), so after a failed deploy
-- `prisma migrate resolve --rolled-back 20261202130000_chat_threads` and a
-- redeploy finish the job whatever the first attempt left behind.

-- Fail fast rather than queue behind a long transaction while holding locks
-- every later query on notifications or users would wait on.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "chat_threads" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "chatAreaId" UUID NOT NULL,
    "candidateId" UUID NOT NULL,
    "candidateLeftAt" TIMESTAMP(3),
    "lastMessageAt" TIMESTAMP(3),
    "lastFromCandidate" BOOLEAN NOT NULL DEFAULT false,
    "backfilledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_threads_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chat_threads_chatAreaId_fkey" FOREIGN KEY ("chatAreaId") REFERENCES "chat_areas"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "chat_threads_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "chat_thread_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "threadId" UUID NOT NULL,
    "senderId" UUID NOT NULL,
    "kind" "ChatMessageKind" NOT NULL DEFAULT 'TEXT',
    "body" TEXT NOT NULL,
    "attachmentUrl" TEXT,
    "broadcastId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_thread_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chat_thread_messages_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "chat_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "chat_thread_messages_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "chat_threads_chatAreaId_candidateId_key" ON "chat_threads"("chatAreaId", "candidateId");
CREATE INDEX IF NOT EXISTS "chat_threads_candidateId_lastMessageAt_idx" ON "chat_threads"("candidateId", "lastMessageAt" DESC);
CREATE INDEX IF NOT EXISTS "chat_threads_chatAreaId_lastMessageAt_idx" ON "chat_threads"("chatAreaId", "lastMessageAt" DESC);
CREATE UNIQUE INDEX IF NOT EXISTS "chat_thread_messages_threadId_broadcastId_key" ON "chat_thread_messages"("threadId", "broadcastId");
CREATE INDEX IF NOT EXISTS "chat_thread_messages_threadId_createdAt_idx" ON "chat_thread_messages"("threadId", "createdAt");

-- At most one unread CHAT_MESSAGE row per person per thread. Thread-era rows
-- key on chatThreadId and carry the area as "areaId", never "chatAreaId", so
-- they stay out of notifications_unread_chat_message_unique, which the
-- room-era code keeps using until the legacy rooms are dropped. Raw SQL by
-- design, like that index: Prisma cannot express a partial expression index.
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_unread_chat_thread_unique"
    ON "notifications" ("userId", ("payload" ->> 'chatThreadId'))
 WHERE "kind" = 'CHAT_MESSAGE' AND "readAt" IS NULL;

-- Copies whatever the legacy rooms hold that the threads do not, and returns
-- what it did: threads and thread messages it added, and how many legacy
-- messages still have no copy in any thread (company posts nobody left can be
-- shown). It runs here, again in the code-switch migration, and once more
-- before the legacy tables are dropped, because code built before the switch
-- keeps writing to the rooms until then. It never updates or deletes a thread
-- or a thread message, and the sort keys only move forward, so it can run
-- beside live thread traffic. The one exception is step 1b, which keeps
-- "left" true to the rooms between runs.
--
-- Times are written as UTC explicitly: the app stores UTC in timestamps without
-- a zone, and now() alone would be the server's local time.
--
-- Step 1b reads seats, which tell the truth only while room-era code serves:
-- once thread code serves, nothing writes seats. So it runs only when asked,
-- and only this migration and the code-switch migration (which runs before
-- the switch build serves) ask. Every other run, checks and the contract run
-- included, takes the default.
CREATE OR REPLACE FUNCTION chat_threads_backfill(reconcile_departures boolean DEFAULT false)
RETURNS TABLE (threads_added integer, copies_added integer, unplaced integer)
LANGUAGE plpgsql AS $$
DECLARE
  n integer;
BEGIN
  -- 1. A thread for every candidate who holds a seat or ever posted. One
  --    without a seat left the room only if leaveChat recorded it (the audit
  --    row it writes in the same transaction as the seat delete); otherwise
  --    rejection or withdrawal took the seat, and their stage decides whether
  --    the thread is open. backfilledAt marks the thread as made here; nothing
  --    else writes it.
  INSERT INTO chat_threads ("chatAreaId", "candidateId", "candidateLeftAt", "backfilledAt")
  SELECT x.area, x.uid,
         CASE WHEN NOT x.seated AND EXISTS (
                SELECT 1 FROM audit_events e
                 WHERE e.action = 'CHAT_PARTICIPANT_REMOVED' AND e.entity = 'chat_area'
                   AND e."entityId" = x.area::text AND e."actorId" = x.uid)
              THEN timezone('utc', now()) END,
         timezone('utc', now())
    FROM (SELECT area, uid, bool_or(seated) AS seated
            FROM (SELECT "chatAreaId" AS area, "userId" AS uid, true AS seated FROM chat_participants
                  UNION ALL
                  SELECT "chatAreaId", "senderId", false FROM chat_messages) s
           GROUP BY area, uid) x
    JOIN users u ON u.id = x.uid AND u."userType" = 'JOB_SEEKER'
  ON CONFLICT ("chatAreaId", "candidateId") DO NOTHING;
  GET DIAGNOSTICS threads_added = ROW_COUNT;

  -- 1b. While room-era code serves, the seat is the truth: a candidate who
  --     left and was added back is in the room again, and one who left after
  --     the run that made their thread is not. Leaving is told from rejection
  --     by leaveChat's audit row since that run. The minute of slack covers
  --     the app stamping that row before it commits, on its own clock. Neither
  --     touches a thread that thread code wrote to (a row that is no copy of a
  --     room message).
  IF reconcile_departures THEN
    UPDATE chat_threads t
       SET "candidateLeftAt" = NULL
     WHERE t."candidateLeftAt" IS NOT NULL
       AND EXISTS (SELECT 1 FROM chat_participants p
                    WHERE p."chatAreaId" = t."chatAreaId" AND p."userId" = t."candidateId")
       AND NOT EXISTS (SELECT 1 FROM chat_thread_messages c
                        WHERE c."threadId" = t.id
                          AND NOT EXISTS (SELECT 1 FROM chat_messages m
                                           WHERE m.id = coalesce(c."broadcastId", c.id)));
    UPDATE chat_threads t
       SET "candidateLeftAt" = timezone('utc', now())
     WHERE t."backfilledAt" IS NOT NULL
       AND t."candidateLeftAt" IS NULL
       AND NOT EXISTS (SELECT 1 FROM chat_participants p
                        WHERE p."chatAreaId" = t."chatAreaId" AND p."userId" = t."candidateId")
       AND EXISTS (SELECT 1 FROM audit_events e
                    WHERE e.action = 'CHAT_PARTICIPANT_REMOVED' AND e.entity = 'chat_area'
                      AND e."entityId" = t."chatAreaId"::text AND e."actorId" = t."candidateId"
                      AND e."createdAt" >= t."backfilledAt" - interval '1 minute')
       AND NOT EXISTS (SELECT 1 FROM chat_thread_messages c
                        WHERE c."threadId" = t.id
                          AND NOT EXISTS (SELECT 1 FROM chat_messages m
                                           WHERE m.id = coalesce(c."broadcastId", c.id)));
  END IF;

  -- 2. A candidate's own messages move into their thread under the same id.
  INSERT INTO chat_thread_messages (id, "threadId", "senderId", kind, body, "attachmentUrl", "createdAt")
  SELECT m.id, t.id, m."senderId", m.kind, m.body, m."attachmentUrl", m."createdAt"
    FROM chat_messages m
    JOIN chat_threads t ON t."chatAreaId" = m."chatAreaId" AND t."candidateId" = m."senderId"
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS copies_added = ROW_COUNT;

  -- 3. Each company message is copied into every thread whose candidate could
  --    read it: a seated candidate read the whole room; one without a seat
  --    provably read it up to their own last post.
  INSERT INTO chat_thread_messages ("threadId", "senderId", kind, body, "attachmentUrl", "broadcastId", "createdAt")
  SELECT t.id, m."senderId", m.kind, m.body, m."attachmentUrl", m.id, m."createdAt"
    FROM chat_messages m
    JOIN chat_areas a ON a.id = m."chatAreaId" AND m."senderId" = a."companyId"
    JOIN chat_threads t ON t."chatAreaId" = a.id
   WHERE EXISTS (SELECT 1 FROM chat_participants p
                  WHERE p."chatAreaId" = a.id AND p."userId" = t."candidateId")
      OR m."createdAt" <= (SELECT max(o."createdAt") FROM chat_messages o
                            WHERE o."chatAreaId" = a.id AND o."senderId" = t."candidateId")
  ON CONFLICT ("threadId", "broadcastId") DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  copies_added := copies_added + n;

  -- 4. Sort keys, only ever moving forward.
  UPDATE chat_threads t
     SET "lastMessageAt" = l."createdAt", "lastFromCandidate" = (l."senderId" = t."candidateId")
    FROM (SELECT DISTINCT ON ("threadId") "threadId", "senderId", "createdAt"
            FROM chat_thread_messages
           ORDER BY "threadId", "createdAt" DESC, id DESC) l
   WHERE l."threadId" = t.id AND (t."lastMessageAt" IS NULL OR l."createdAt" > t."lastMessageAt");

  SELECT count(*)::integer INTO unplaced
    FROM chat_messages m
   WHERE NOT EXISTS (SELECT 1 FROM chat_thread_messages c WHERE c.id = m.id)
     AND NOT EXISTS (SELECT 1 FROM chat_thread_messages c WHERE c."broadcastId" = m.id);

  -- Steps 5 and 6 update many notifications in no particular order, as "mark all
  -- read" does, so the two would deadlock row by row. Writers wait here instead.
  -- The lock is held to commit, so nothing that grows with the messages may run
  -- after it: the count above took 50 seconds here at 50,000 messages.
  LOCK TABLE notifications IN SHARE ROW EXCLUSIVE MODE;

  -- 5. Chat notifications point at the reader's own thread. Compared as text,
  --    so a malformed payload is skipped, never cast. A row that would
  --    duplicate an unread row the thread already has is left alone.
  UPDATE notifications n
     SET payload = n.payload || jsonb_build_object('chatThreadId', t.id::text, 'areaId', t."chatAreaId"::text)
    FROM chat_threads t
   WHERE n.kind IN ('CHAT_MESSAGE', 'CHAT_AREA_ADDED')
     AND NOT (n.payload ? 'chatThreadId')
     AND t."chatAreaId"::text = n.payload ->> 'chatAreaId'
     AND t."candidateId" = n."userId"
     AND NOT (n.kind = 'CHAT_MESSAGE' AND n."readAt" IS NULL AND EXISTS (
           SELECT 1 FROM notifications d
            WHERE d."userId" = n."userId" AND d.kind = 'CHAT_MESSAGE' AND d."readAt" IS NULL
              AND d.payload ->> 'chatThreadId' = t.id::text));

  -- 6. A chat notification about an area where its reader has no thread (a
  --    candidate who lost their seat without posting) would open a 404, in
  --    the rooms today as in the threads: drop the link, keep the message.
  --    A seated reader without a thread was seated since step 1 looked; the
  --    next run gives them one.
  UPDATE notifications n
     SET payload = n.payload - 'chatAreaId'
   WHERE n.kind IN ('CHAT_MESSAGE', 'CHAT_AREA_ADDED')
     AND NOT (n.payload ? 'chatThreadId')
     AND jsonb_typeof(n.payload -> 'chatAreaId') = 'string'
     AND NOT EXISTS (SELECT 1 FROM chat_threads t
                      WHERE t."chatAreaId"::text = n.payload ->> 'chatAreaId'
                        AND t."candidateId" = n."userId")
     AND NOT EXISTS (SELECT 1 FROM chat_participants p
                      WHERE p."chatAreaId"::text = n.payload ->> 'chatAreaId'
                        AND p."userId" = n."userId");

  RETURN NEXT;
END;
$$;
