-- A spam complaint now switches the digest off instead of suppressing every
-- email (app/api/v1/webhooks/resend/route.ts). Rows suppressed for a complaint
-- under the old rule move to the new one: digest off, address deliverable, so
-- the candidate gets interview, offer and status emails again. Re-running it
-- matches no rows.
UPDATE "users"
   SET "digestOptIn" = false,
       "emailSuppressedAt" = NULL,
       "emailSuppressionReason" = NULL
 WHERE "emailSuppressionReason" = 'COMPLAINED';
