-- NotificationKind += CHAT_MESSAGE (the company posted in a chat the person is
-- in). One enum value per migration; see 20261010123000_audit_action_job_reported.
-- The next migration's index names the value, so it cannot share this file.
ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'CHAT_MESSAGE';
