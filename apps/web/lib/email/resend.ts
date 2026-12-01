import { Resend, type CreateEmailOptions, type CreateEmailRequestOptions } from 'resend';
import { db } from '@/lib/db';

let _resend: Resend | null = null;

function resend(): Resend {
  if (_resend) return _resend;
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY not set');
  _resend = new Resend(key);
  return _resend;
}

export const EMAIL_FROM = process.env.EMAIL_FROM ?? 'Joblify <noreply@joblify.example>';

// The SDK reports an API failure in `error` instead of throwing, so a caller
// that only awaits the send drops a refused email without a trace.
export async function sendEmail(
  payload: CreateEmailOptions,
  options?: CreateEmailRequestOptions,
): Promise<void> {
  const { error } = await resend().emails.send(payload, options);
  // invalid_idempotent_request: the key was already used with a different
  // payload, so this email already went out.
  if (error && error.name !== 'invalid_idempotent_request') {
    throw new Error(`resend: ${error.name}: ${error.message}`);
  }
}

// True if the address bounced or filed a complaint. Transactional callers should
// skip sending to suppressed recipients; bulk senders filter at the query level.
//
// findFirst, not findUnique: email is only unique among active rows (a
// soft-deleted user can share an email with the active one who now owns it —
// see the users_email_partial_unique migration), so it's no longer a
// schema-level unique field. deletedAt: null pins this to the active owner,
// which is the only account callers here ever mean.
export async function isEmailSuppressed(email: string): Promise<boolean> {
  const u = await db.user.findFirst({
    where: { email, deletedAt: null },
    select: { emailSuppressedAt: true },
  });
  return Boolean(u?.emailSuppressedAt);
}
