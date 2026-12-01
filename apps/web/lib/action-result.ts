/**
 * The result contract every Server Action uses for *expected* failures.
 *
 * Why this exists: React does not forward a thrown error's message to the
 * client in a production build. It replaces it, verbatim, with
 *
 *   "An error occurred in the Server Components render. The specific message
 *    is omitted in production builds to avoid leaking sensitive details. A
 *    digest property is included on this error instance which may provide
 *    additional details about the nature of the error."
 *
 * Twenty-two carefully-worded failure messages — "Daily application limit
 * reached. Try again tomorrow.", "You already applied to this job." — were
 * being thrown, caught in a client component as `err.message`, and rendered
 * into a toast. In production every one of them showed that paragraph instead.
 *
 * It never appeared in review because dev builds do not redact, and never
 * failed a test because unit tests call the action directly and see the real
 * string.
 *
 * The rule, which app/actions/chat.ts already stated and followed:
 *
 *   Expected failures (rate limit, validation, "already applied", a plan gate)
 *   RETURN a result. Unexpected ones (auth, DB, programmer error) still THROW,
 *   because those belong to error.tsx and Sentry, not to a toast.
 *
 * AuthError and its kin are deliberately still thrown.
 */

import { unstable_rethrow } from 'next/navigation';

export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

/** Success. `succeed()` for actions whose success carries no value. */
export function succeed(): ActionResult;
export function succeed<T>(data: T): ActionResult<T>;
export function succeed<T>(data?: T): ActionResult<T | undefined> {
  return { ok: true, data };
}

/** An expected failure, with the message the user should actually read. */
export function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

/** An expected failure an action returned, rethrown on the client by `unwrap()`. */
export class ActionFailure extends Error {}

/**
 * Client-side unwrap for the common case: a call site that already sits in a
 * try/catch and wants an expected failure to reach the same handler as an
 * unexpected one. Throws on the client, where messages are not redacted, so
 * `errorMessage()` in that handler shows the real text.
 */
export function unwrap<T>(result: ActionResult<T>): T {
  if (!result.ok) throw new ActionFailure(result.error);
  return result.data;
}

/** A fault, for a form: what the person typed is still on screen. */
export const SERVER_FAULT =
  'Something went wrong on our side. What you entered is still here, so try again in a moment.';
/** A fault, for a button with nothing typed to keep. */
export const SERVER_FAULT_SHORT = 'Something went wrong on our side. Try again in a moment.';
export const CONNECTION_LOST = "We couldn't reach Joblify. Check your connection and try again.";

/**
 * The text to show for an error caught around an action call.
 *
 * Only a reason the action returned is shown as written. Any other throw is a
 * fault whose text was written for a log, not a person (production replaces it
 * with the paragraph above; development forwards it raw), so it reads as
 * `fallback`. A dropped connection rejects with a TypeError in every browser.
 *
 * A redirect is rethrown: Next ends an action that redirects (an expired
 * session's sign-in, or a success that navigates) by rejecting its promise.
 */
export function errorMessage(err: unknown, fallback: string = SERVER_FAULT): string {
  unstable_rethrow(err);
  if (err instanceof ActionFailure) return err.message;
  if (err instanceof TypeError && /fetch|network|load failed/i.test(err.message)) {
    return CONNECTION_LOST;
  }
  return fallback;
}
