import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { ChatMessageKind } from '@prisma/client';
import { toChatMessages, LATEST_MESSAGES_TAKE } from '@/app/components/chat/latest-messages';

// The polled read behind an open chat thread. Its gate is viewThread, whose
// matrix over real rows is chat-threads-privacy.db.test.tsx.

const m = vi.hoisted(() => ({ currentUser: vi.fn(), viewThread: vi.fn() }));

vi.mock('@/lib/auth', () => ({ currentUser: m.currentUser }));
vi.mock('@/lib/chat/thread', () => ({ viewThread: m.viewThread }));

const { GET } = await import('@/app/api/v1/chats/[id]/messages/route');

const poll = () => GET(new Request('http://t/'), { params: Promise.resolve({ id: 'thread1' }) });

type Row = {
  id: string;
  senderId: string;
  kind: ChatMessageKind;
  body: string;
  attachmentUrl: string | null;
  broadcastId: string | null;
  createdAt: Date;
  sender: { firstName: string | null; lastName: string | null };
};

function row(over: Partial<Row> = {}): Row {
  return {
    id: 'msg1',
    senderId: 'company1',
    kind: 'TEXT',
    body: 'hello',
    attachmentUrl: null,
    broadcastId: null,
    createdAt: new Date('2026-03-09T10:00:00.000Z'),
    sender: { firstName: null, lastName: null },
    ...over,
  };
}

const area = { companyId: 'company1', companyName: 'Acme Inc.' };
const one = (over: Partial<Row>) => toChatMessages([row(over)], area).messages[0]!;

beforeEach(() => {
  vi.clearAllMocks();
  m.currentUser.mockResolvedValue({ id: 'seeker1' });
  m.viewThread.mockResolvedValue({
    moderated: false,
    party: 'CANDIDATE',
    closed: 'NOT_IN_PROCESS',
    header: { candidate: { name: 'Ada' } },
    ...toChatMessages([row()], area),
  });
});

describe('GET /api/v1/chats/[id]/messages', () => {
  it('401s an unauthenticated request without reading a thread', async () => {
    m.currentUser.mockResolvedValue(null);
    expect((await poll()).status).toBe(401);
    expect(m.viewThread).not.toHaveBeenCalled();
  });

  it('reads the thread as the signed-in user', async () => {
    await poll();
    expect(m.viewThread).toHaveBeenCalledWith('thread1', 'seeker1');
  });

  // 404 rather than 403: a stranger must not be able to learn which thread ids
  // exist, nor a company which of its threads were hidden after a report.
  it('gives a stranger and a company whose job was moderated the same 404', async () => {
    m.viewThread.mockResolvedValue(null);
    const stranger = await poll();
    m.viewThread.mockResolvedValue({ moderated: true, party: 'COMPANY' });
    const moderated = await poll();
    expect([stranger.status, moderated.status]).toEqual([404, 404]);
    expect(await moderated.text()).toBe(await stranger.text());
  });

  it('returns the messages and nothing else, and lets no shared cache hold them', async () => {
    const res = await poll();
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({
      truncated: false,
      messages: [expect.objectContaining({ id: 'msg1', body: 'hello' })],
    });
  });
});

describe('toChatMessages', () => {
  const newestFirst = [
    row({ id: 'c', createdAt: new Date('2026-03-09T12:00:00.000Z') }),
    row({ id: 'b', createdAt: new Date('2026-03-09T11:00:00.000Z') }),
    row({ id: 'a', createdAt: new Date('2026-03-09T10:00:00.000Z') }),
  ];

  it("names the company's own unnamed messages after the company", () => {
    expect(one({})).toMatchObject({ senderName: 'Acme Inc.', employerName: 'Acme Inc.' });
  });

  it("marks the company's messages with the employer's name, even under a recruiter's name", () => {
    expect(one({ sender: { firstName: 'Jane', lastName: 'Okello' } })).toMatchObject({
      senderName: 'Jane Okello',
      employerName: 'Acme Inc.',
    });
  });

  it('names a candidate, without the employer marker', () => {
    expect(
      one({ senderId: 'seeker1', sender: { firstName: 'Ada', lastName: 'Lovelace' } }),
    ).toMatchObject({ senderName: 'Ada Lovelace', employerName: null });
  });

  // An intern who only subscribed has not given the company their e-mail, so a
  // nameless candidate is never named by it, whatever the row carries.
  it('never names a candidate by e-mail', () => {
    const sender = { firstName: null, lastName: null, email: 'ada@x.test' };
    const dto = one({ senderId: 'seeker1', sender });
    expect(dto.senderName).toBe('Job seeker');
    expect(JSON.stringify(dto)).not.toContain('ada@x.test');
  });

  it('flags a copy of a message sent to everyone', () => {
    expect(one({}).broadcast).toBe(false);
    expect(one({ broadcastId: 'b1' }).broadcast).toBe(true);
  });

  it('flips a newest-first window back into reading order', () => {
    expect(toChatMessages(newestFirst, area).messages.map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  // The page render and the poll must produce byte-identical objects, and a
  // Date does not survive JSON.
  it('serialises createdAt as an ISO string', () => {
    expect(one({}).createdAt).toBe('2026-03-09T10:00:00.000Z');
  });

  it('flags truncation only on an exactly-full window', () => {
    expect(toChatMessages(newestFirst, area).truncated).toBe(false);
    const full = Array.from({ length: LATEST_MESSAGES_TAKE }, (_, i) => row({ id: String(i) }));
    expect(toChatMessages(full, area).truncated).toBe(true);
  });
});
