-- Private chat threads, step 1 of 3: copy the shared rooms into the threads
-- (see 20261202130000_chat_threads). Rerunning it adds nothing, so a failed
-- deploy recovers with
-- `prisma migrate resolve --rolled-back 20261202130100_chat_threads_backfill`
-- and a redeploy.
SET LOCAL lock_timeout = '5s';

SELECT * FROM chat_threads_backfill(reconcile_departures => true);
