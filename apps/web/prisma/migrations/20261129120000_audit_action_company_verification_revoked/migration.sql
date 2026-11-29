-- AuditAction += COMPANY_VERIFICATION_REVOKED (an admin revoking a verified
-- company). One enum value per migration; see 20261010123000_audit_action_job_reported.
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'COMPANY_VERIFICATION_REVOKED';
