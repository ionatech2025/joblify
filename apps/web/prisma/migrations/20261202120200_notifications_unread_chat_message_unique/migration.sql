-- At most one unread CHAT_MESSAGE notification per person per chat area, so a
-- busy room bumps one row instead of flooding the list. sendChatMessage writes
-- it with INSERT ... ON CONFLICT on this index; once the person reads the row
-- it leaves the index and the next message opens a new one.
--
-- Partial expression indexes aren't expressible in the Prisma schema; raw-SQL
-- only by design, like users_email_active_unique
-- (20260826182603_users_email_partial_unique). If a future `prisma migrate dev`
-- diff proposes dropping it as drift, hand-remove that DROP.
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_unread_chat_message_unique"
    ON "notifications" ("userId", ("payload" ->> 'chatAreaId'))
 WHERE "kind" = 'CHAT_MESSAGE' AND "readAt" IS NULL;
