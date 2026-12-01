import { describe, it, expect } from 'vitest';
import { errorMessage, fail, unwrap } from '@/lib/action-result';

// What a person reads when a Server Action call fails, for each way Next can
// deliver that failure to the client.

const REDACTED =
  'An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details. A digest property is included on this error instance which may provide additional details about the nature of the error.';

function caught(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
}

describe('errorMessage', () => {
  it("shows the reason an action returned, rethrown by unwrap()", () => {
    const err = caught(() => unwrap(fail('You can save up to 20 searches.')));
    expect(errorMessage(err)).toBe('You can save up to 20 searches.');
  });

  it('says the input is kept and to try again when production redacts a fault', () => {
    const err = Object.assign(new Error(REDACTED), { digest: '2817380120' });
    const message = errorMessage(err);
    expect(message).not.toContain('Server Components');
    expect(message).toMatch(/still here/i);
    expect(message).toMatch(/try again/i);
  });

  it("never shows a fault's own text, which development builds forward unredacted", () => {
    const err = Object.assign(new Error('FORBIDDEN'), { digest: '1' });
    expect(errorMessage(err)).not.toContain('FORBIDDEN');
    expect(errorMessage(new Error('Invalid `prisma.jobPost.update()` invocation'))).not.toContain(
      'prisma',
    );
  });

  it('uses the caller’s wording for a fault when it has one', () => {
    expect(errorMessage(new Error(REDACTED), 'Try again in a moment.')).toBe(
      'Try again in a moment.',
    );
  });

  it('calls a dropped connection a connection problem, in every browser’s wording', () => {
    for (const text of [
      'Failed to fetch',
      'NetworkError when attempting to fetch resource.',
      'Load failed',
    ]) {
      const message = errorMessage(new TypeError(text));
      expect(message).not.toContain(text);
      expect(message).toMatch(/connection/i);
    }
  });

  it('rethrows a redirect, so a sign-in or a success that navigates is not shown as an error', () => {
    const redirect = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;push;/sign-in;307;',
    });
    expect(caught(() => errorMessage(redirect))).toBe(redirect);
  });
});
