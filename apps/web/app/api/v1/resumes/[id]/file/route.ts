import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { resumeDownloadLimit } from '@/lib/ratelimit';
import { openBlobStream, readBlobBytes, RESUME_MIME, type ResumeMime } from '@/lib/storage/blob';
import { logger } from '@/lib/observability/logger';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The only way to read a stored résumé.
 *
 * Résumés live in a private Blob store, so a storage URL opens nothing on its
 * own; this route is where "who may read this document" is decided, per
 * request, next to the read — the pattern Vercel's private-blob guidance asks
 * for (verify auth in the route handler, never in middleware or a CDN cache).
 *
 * Who may read résumé R:
 *   - its owner (while it is not deleted);
 *   - a COMPANY that owns a job R was submitted to, via an application that is
 *     still live (a WITHDRAWN application withdraws the employer's access too,
 *     and so does the candidate deleting their account), on a job an admin has
 *     not removed after a report (its applicants were warned about the employer).
 * Nobody else — in particular not other companies, other candidates, or admins
 * (the verification queue never needs a candidate's document).
 *
 * A non-authorised caller gets 404, not 403, so ids cannot be probed.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await currentUser();
  if (!user) return failure(req, 401, 'unauthenticated');

  const rl = await resumeDownloadLimit(user.id);
  if (!rl.success) return failure(req, 429, 'rate-limited');

  const { id } = await params;
  if (!UUID.test(id)) return failure(req, 404, 'not found');

  const resume = await db.resume.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      title: true,
      fileBlobUrl: true,
      fileMime: true,
      deletedAt: true,
      user: { select: { deletedAt: true } },
    },
  });
  if (!resume) return failure(req, 404, 'not found');

  let allowed = false;
  if (resume.userId === user.id) {
    allowed = resume.deletedAt === null;
  } else if (user.userType === 'COMPANY' && resume.user.deletedAt === null) {
    const grant = await db.jobApplication.findFirst({
      where: {
        resumeId: resume.id,
        status: { not: 'WITHDRAWN' },
        jobPost: { companyId: user.id, reports: { none: { status: 'ACTIONED' } } },
      },
      select: { id: true },
    });
    allowed = grant !== null;
  }
  if (!allowed) return failure(req, 404, 'not found');

  const mime = RESUME_MIME.includes(resume.fileMime as ResumeMime)
    ? resume.fileMime
    : 'application/octet-stream';

  // Always a download, never rendered inline in our origin: a hostile PDF must
  // not execute in a page that shares cookies with the signed-in session.
  const headers = new Headers({
    'Content-Type': mime,
    'Content-Disposition': contentDisposition(resume.title, mime),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });

  try {
    if (resume.fileBlobUrl.startsWith('data:')) {
      // Local-development locators only (readBlobBytes refuses them in prod).
      const bytes = await readBlobBytes(resume.fileBlobUrl, { maxBytes: 10 * 1024 * 1024 });
      return new Response(Buffer.from(bytes), { headers });
    }
    const opened = await openBlobStream(resume.fileBlobUrl);
    if (!opened) return failure(req, 404, 'not found');
    return new Response(opened.stream, { headers });
  } catch (err) {
    logger.error({ err, resumeId: resume.id }, 'resume download failed');
    return failure(req, 502, 'file unavailable');
  }
}

/**
 * Every link to this route is a plain navigation (in place from the résumé
 * list, in a new tab from the builder and the applicants board), so a failure
 * answered with JSON put {"error":…} where the person's page was. A navigation
 * gets a page that says what happened; a fetch caller still gets JSON.
 */
function failure(req: Request, status: 401 | 404 | 429 | 502, error: string): Response {
  if (!req.headers.get('accept')?.includes('text/html')) {
    return NextResponse.json({ error }, { status });
  }
  // A parsed URL's path has quotes and angle brackets percent-encoded, so it is
  // safe inside a double-quoted attribute.
  const path = new URL(req.url).pathname;
  const body = {
    401: `<p>Your session has ended. <a href="/sign-in?redirect_url=${encodeURIComponent(path)}">Sign in again</a> to open this résumé.</p>`,
    404: '<p>This résumé is no longer available. It may have been deleted, or the application it came with was withdrawn.</p><p><a href="/">Go to Joblify</a></p>',
    429: `<p>You have opened a lot of résumés in a short time. Wait a few minutes, then <a href="${path}">try again</a>.</p>`,
    502: `<p>We could not fetch the file just now. <a href="${path}">Try again</a> in a few minutes.</p>`,
  }[status];
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Résumé unavailable · Joblify</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.25rem;color:#111}
h1{font-size:1.4rem}a{color:inherit}</style></head>
<body><main><h1>We couldn't open this résumé</h1>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}

const EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
};

function contentDisposition(title: string, mime: string): string {
  const ext = EXT[mime] ?? '';
  const base =
    title
      .replace(/\.(pdf|docx?)$/i, '')
      .replace(/[^\w .-]+/g, '_')
      .trim()
      .slice(0, 80) || 'resume';
  const ascii = `${base}${ext}`.replace(/"/g, '');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(ascii)}`;
}
