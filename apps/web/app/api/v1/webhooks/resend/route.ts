import { NextResponse } from 'next/server';
import { Webhook } from 'svix';
import { headers } from 'next/headers';
import { db } from '@/lib/db';
import { logger } from '@/lib/observability/logger';

// Resend webhook handler. Tracks delivery state for transactional + digest
// emails. Stored events: email.sent / delivered / opened / bounced /
// complained. We don't persist all of these — just enough for compliance
// (bounce suppression, and a complaint switching the digest off).

type ResendEvent = {
  type: string;
  data: {
    email_id: string;
    to: string[];
    subject?: string;
    created_at?: string;
  };
};

export async function POST(req: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret)
    return NextResponse.json({ error: 'RESEND_WEBHOOK_SECRET missing' }, { status: 500 });

  const headerPayload = await headers();
  const svixId = headerPayload.get('svix-id');
  const svixTimestamp = headerPayload.get('svix-timestamp');
  const svixSignature = headerPayload.get('svix-signature');
  if (!svixId || !svixTimestamp || !svixSignature) {
    return NextResponse.json({ error: 'missing svix headers' }, { status: 400 });
  }

  const body = await req.text();
  let evt: ResendEvent;
  try {
    evt = new Webhook(secret).verify(body, {
      'svix-id': svixId,
      'svix-timestamp': svixTimestamp,
      'svix-signature': svixSignature,
    }) as ResendEvent;
  } catch (err) {
    logger.warn({ err }, 'resend webhook signature invalid');
    return NextResponse.json({ error: 'invalid signature' }, { status: 400 });
  }

  const emails = evt.data.to ?? [];

  // A hard bounce means the address cannot take mail, so every send skips it
  // (sender reputation). The Clerk webhook clears this when the address changes.
  if (evt.type === 'email.bounced' && emails.length > 0) {
    const result = await db.user.updateMany({
      where: { email: { in: emails }, emailSuppressedAt: null },
      data: { emailSuppressedAt: new Date(), emailSuppressionReason: 'BOUNCED' },
    });
    logger.warn({ type: evt.type, matched: result.count }, 'recipients suppressed');
  }

  // A spam report withdraws consent to marketing mail, like the one-click
  // unsubscribe. It is not a reason to stop interview, offer or status emails
  // the candidate is waiting for.
  if (evt.type === 'email.complained' && emails.length > 0) {
    const optedOut = await db.user.updateManyAndReturn({
      where: { email: { in: emails }, digestOptIn: true },
      data: { digestOptIn: false },
      select: { id: true },
    });
    if (optedOut.length > 0) {
      await db.auditEvent.createMany({
        data: optedOut.map(({ id }) => ({
          actorId: id,
          action: 'CONSENT_UPDATED' as const,
          entity: 'user',
          entityId: id,
          before: { digestOptIn: true },
          after: { digestOptIn: false, via: 'spam-complaint' },
        })),
      });
    }
    logger.warn({ type: evt.type, matched: optedOut.length }, 'digest switched off on complaint');
  }

  logger.info({ type: evt.type, emailId: evt.data.email_id }, 'resend webhook');
  return NextResponse.json({ received: true });
}
