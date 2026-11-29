import { db } from './db';
import type { AuditAction } from '@prisma/client';

// withAudit wraps a state-changing operation: it runs the work, then writes
// an AuditEvent in the same transaction so the audit log can never drift
// from reality. Use this for every Server Action / Route Handler that mutates.

export type AuditContext = {
  actorId: string | null;
  ip: string | null;
  ua: string | null;
};

export type AuditMeta = {
  action: AuditAction;
  entity: string;
  entityId?: string;
  before?: unknown;
  // `result` is whatever the wrapped op returns. Loosely typed on purpose so
  // the generic T is inferred purely from `fn` (annotating it here re-introduces
  // a callback-inference ordering trap that collapses T to `unknown`).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  after?: (result: any) => unknown;
};

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

export async function withAudit<T>(
  ctx: AuditContext,
  meta: AuditMeta,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.$transaction(async (tx) => {
    const result = await fn(tx);
    await recordAudit(tx, ctx, meta, result);
    return result;
  });
}

// For a step that owns its own audit row inside a caller's transaction, such
// as a revocation reached from two admin actions.
export async function recordAudit(
  tx: Tx,
  ctx: AuditContext,
  meta: AuditMeta,
  result?: unknown,
): Promise<void> {
  await tx.auditEvent.create({
    data: {
      actorId: ctx.actorId,
      action: meta.action,
      entity: meta.entity,
      entityId: meta.entityId ?? null,
      before: (meta.before ?? null) as never,
      after: (meta.after ? meta.after(result) : null) as never,
      ip: ctx.ip,
      ua: ctx.ua,
    },
  });
}
