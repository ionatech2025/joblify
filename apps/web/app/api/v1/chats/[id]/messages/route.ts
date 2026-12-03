import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { viewThread } from '@/lib/chat/thread';
import type { ChatMessageDTO } from '@/app/components/chat/latest-messages';

export type ChatMessagesResponse = {
  messages: ChatMessageDTO[];
  truncated: boolean;
};

/**
 * The polled read behind an open chat thread (`id` is the thread).
 *
 * The gate is viewThread, the same one the thread pages use: the thread's
 * candidate or its area's company, nobody else. Anyone else, an unknown id,
 * and a company whose job was removed after a report all get the same 404, so
 * this cannot be used to probe which threads exist.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const { id } = await params;
  const view = await viewThread(id, user.id);
  if (!view || view.moderated) return NextResponse.json({ error: 'not found' }, { status: 404 });

  const body: ChatMessagesResponse = { messages: view.messages, truncated: view.truncated };
  // Per-user content: never let a shared cache hold it.
  return NextResponse.json(body, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
