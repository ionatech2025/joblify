-- AuditAction += CHAT_PARTICIPANT_REMOVED (a job seeker leaving a chat area).
-- One enum value per migration; see 20261010123000_audit_action_job_reported.
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'CHAT_PARTICIPANT_REMOVED';
