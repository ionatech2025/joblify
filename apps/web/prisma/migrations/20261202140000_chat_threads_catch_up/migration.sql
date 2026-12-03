-- Private chat threads, step 2 of 3 (switch). The build this migration ships
-- with reads and writes only threads. Room-era code kept serving since step 1,
-- so copy what it wrote, and mark candidates who left a room since, before the
-- new build serves. This is the last run that may trust seats: the build
-- about to serve never writes them, so the run passes reconcile_departures
-- here and nowhere after. See 20261202130000_chat_threads for the function.
SET LOCAL lock_timeout = '5s';

SELECT * FROM chat_threads_backfill(reconcile_departures => true);
