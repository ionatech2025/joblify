-- Private chat threads: the release after the switch. The build before the
-- switch served until its deploy finished, after the catch-up had run, so copy
-- what it wrote to the rooms since. See 20261202130000_chat_threads.
SET LOCAL lock_timeout = '5s';

-- The copy gives a room post to everyone seated, and nothing has kept seats
-- since the switch. So set aside, for this run, the seats of candidates whose
-- chat is closed to them now: they left, are out of the job's process, or do not
-- subscribe as a virtual intern. A late post sent while one of them was still in
-- the chat stays in the room too, because a seat cannot say when it ended. The
-- seats come back afterwards: the old rooms are dropped only with the owner's
-- approval.
CREATE TEMP TABLE chat_seats_set_aside ON COMMIT DROP AS
SELECT p.*
  FROM chat_participants p
  JOIN chat_areas a ON a.id = p."chatAreaId" AND a."companyId" <> p."userId"
 WHERE EXISTS (SELECT 1 FROM chat_threads t
                WHERE t."chatAreaId" = a.id AND t."candidateId" = p."userId"
                  AND t."candidateLeftAt" IS NOT NULL)
    OR (a.kind = 'JOB'
        AND NOT EXISTS (SELECT 1 FROM job_applications ja
                         WHERE ja."jobPostId" = a."jobPostId" AND ja."jobSeekerId" = p."userId"
                           AND ja.status IN ('SHORTLISTED', 'INTERVIEW_SCHEDULED', 'OFFER_EXTENDED', 'HIRED')))
    OR (a.kind = 'VIRTUAL_INTERN'
        AND NOT EXISTS (SELECT 1 FROM company_subscriptions s
                         WHERE s."companyId" = a."companyId" AND s."jobSeekerId" = p."userId"
                           AND s."profileType" = 'VIRTUAL_INTERN'));

DELETE FROM chat_participants p
 USING chat_seats_set_aside s
 WHERE p."chatAreaId" = s."chatAreaId" AND p."userId" = s."userId";

-- Thread code serves now, and takes the same rows in other orders. A deadlock
-- or a lock timeout here undoes the attempt and tries again: a failed migration
-- would block every later deploy.
DO $$
BEGIN
  FOR attempt IN 1..6 LOOP
    BEGIN
      PERFORM chat_threads_backfill();
      EXIT;
    EXCEPTION WHEN deadlock_detected OR lock_not_available THEN
      IF attempt = 6 THEN RAISE; END IF;
      PERFORM pg_sleep(attempt);
    END;
  END LOOP;
END
$$;

INSERT INTO chat_participants SELECT * FROM chat_seats_set_aside;
