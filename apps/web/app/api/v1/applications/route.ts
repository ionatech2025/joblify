import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { listApplications, parseStatusFilter } from '@/lib/applications/list';

export async function GET(req: Request) {
  const user = await currentUser();
  if (!user || user.userType !== 'JOB_SEEKER')
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const status = parseStatusFilter(new URL(req.url).searchParams.get('status'));
  return NextResponse.json(await listApplications(user.id, status), {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
