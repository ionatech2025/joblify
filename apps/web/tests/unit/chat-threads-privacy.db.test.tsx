import { vi, describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Who can read which conversation, on every surface that shows one, against
// Postgres: every seeded user is tried on every thread. Skips without
// TEST_DATABASE_URL; see docs/TESTING.md.

const m = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_URL_UNPOOLED = url;
  }
  return {
    user: { id: '', userType: '', plan: 'PRO' },
    stop: (kind: string, url = '') => {
      throw new Error(`${kind}${url && ` ${url}`}`);
    },
  };
});

vi.mock('@/lib/auth', () => ({
  requireUser: async () => m.user,
  currentUser: async () => m.user,
  requireRole: async (role: string) =>
    m.user.userType === role ? m.user : m.stop('WRONG_ROLE', role),
  assertPlan: () => {},
  AuthError: class extends Error {},
}));
vi.mock('@/lib/ratelimit', () => ({ chatMessageLimit: async () => ({ success: true }) }));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('next/cache', () => ({ updateTag: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({
  notFound: () => m.stop('NOT_FOUND'),
  redirect: (url: string) => m.stop('REDIRECT', url),
  unstable_rethrow: () => {},
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useSelectedLayoutSegment: () => null,
}));

import { db } from '@/lib/db';
import { leaveChat, openChatThread, reopenChat, sendChatMessage } from '@/app/actions/chat';
import { viewThread } from '@/lib/chat/thread';
import { GET } from '@/app/api/v1/chats/[id]/messages/route';
import SeekerThreadPage from '@/app/(authenticated)/jobseeker/chats/[id]/page';
import SeekerChatsPage from '@/app/(authenticated)/jobseeker/chats/page';
import CompanyChatsPage from '@/app/company/chats/page';
import CompanyAreaLayout from '@/app/company/chats/[id]/layout';
import CompanyEveryonePage from '@/app/company/chats/[id]/page';
import CompanyThreadPage from '@/app/company/chats/[id]/[threadId]/page';
import { chatWorld } from './helpers/chat-world';
import { messageForm } from './helpers/message-form';

type Person = { id: string; userType: string; name: string; plan: 'PRO' };
type Thread = {
  id: string;
  areaId: string;
  company: Person;
  candidate: Person;
  /** In the candidate's and the company's own messages in this thread, and nowhere else. */
  marker: string;
};

const world = chatWorld();
const people: Record<string, Person> = {};
const threads: Thread[] = [];
let areas: Array<{ areaId: string; company: Person }> = [];
const random = randomUUID();

const as = (p: Person) => Object.assign(m.user, { id: p.id, userType: p.userType });

async function html(node: Promise<ReactNode> | ReactNode): Promise<string> {
  const { prelude } = await prerender(
    <QueryClientProvider client={new QueryClient()}>{await node}</QueryClientProvider>,
  );
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

/** What a page showed, or how it refused. */
const outcome = (node: () => Promise<ReactNode>) =>
  html(node()).catch((err: Error) => `refused: ${err.message}`);

const poll = async (id: string) => {
  const res = await GET(new Request('http://t/'), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.text(), cache: res.headers.get('cache-control') };
};

const threadPage = (p: Person, areaId: string, threadId: string) =>
  p.userType === 'COMPANY'
    ? outcome(
        () =>
          CompanyThreadPage({
            params: Promise.resolve({ id: areaId, threadId }),
          }) as Promise<ReactNode>,
      )
    : outcome(
        () => SeekerThreadPage({ params: Promise.resolve({ id: threadId }) }) as Promise<ReactNode>,
      );

async function open(company: Person, areaId: string, candidate: Person): Promise<Thread> {
  as(company);
  const redirect = await openChatThread(areaId, candidate.id).catch((e: Error) => e.message);
  const id = /^REDIRECT \/company\/chats\/[^/]+\/(.+)$/.exec(String(redirect))?.[1];
  if (!id) throw new Error(`no thread: ${JSON.stringify(redirect)}`);
  const marker = `marker-${randomUUID()}`;
  expect(await sendChatMessage({ threadId: id }, null, messageForm(`company ${marker}`))).toEqual({
    ok: true,
  });
  as(candidate);
  expect(await sendChatMessage({ threadId: id }, null, messageForm(`candidate ${marker}`))).toEqual(
    { ok: true },
  );
  const t = { id, areaId, company, candidate, marker };
  threads.push(t);
  return t;
}

const isParty = (p: Person, t: Thread) => p.id === t.company.id || p.id === t.candidate.id;
const each = () => Object.values(people).flatMap((p) => threads.map((t) => [p, t] as const));

describe.skipIf(!process.env.TEST_DATABASE_URL)('chat privacy matrix (real SQL)', () => {
  beforeAll(async () => {
    const acme = (people.acme = await world.company('Acme'));
    const globex = (people.globex = await world.company('Globex'));
    const [ann, ben, zed] = [
      (people.ann = await world.seeker('Ann')),
      (people.ben = await world.seeker('Ben')),
      (people.zed = await world.seeker('Zed')),
    ];
    const ivy = (people.ivy = await world.seeker('Ivy', 'VIRTUAL_INTERN'));
    const jon = (people.jon = await world.seeker('Jon', 'VIRTUAL_INTERN'));
    // No name on file: only their account e-mail could identify them.
    const una = (people.una = await world.seeker('Una', 'VIRTUAL_INTERN', false));
    people.admin = await world.admin('Root');
    // Zed applied but was never shortlisted: in the pipeline, in no conversation.
    const backend = await world.job(acme.id, 'Backend');
    const design = await world.job(acme.id, 'Design');
    const ops = await world.job(globex.id, 'Ops');
    const interns = await world.internArea(acme.id, 'Acme interns');
    await world.apply(backend.jobId, ann.id, 'SHORTLISTED');
    await world.apply(backend.jobId, ben.id, 'INTERVIEW_SCHEDULED');
    await world.apply(backend.jobId, zed.id, 'SUBMITTED');
    await world.apply(design.jobId, ann.id, 'SHORTLISTED');
    await world.apply(ops.jobId, ann.id, 'OFFER_EXTENDED');
    await world.apply(ops.jobId, ben.id, 'SHORTLISTED');
    await world.subscribe(acme.id, ivy.id);
    await world.subscribe(acme.id, jon.id);
    await world.subscribe(acme.id, una.id);
    areas = [
      { areaId: backend.areaId, company: acme },
      { areaId: design.areaId, company: acme },
      { areaId: interns.areaId, company: acme },
      { areaId: ops.areaId, company: globex },
    ];

    await open(acme, backend.areaId, ann);
    await open(acme, backend.areaId, ben);
    await open(acme, design.areaId, ann);
    await open(globex, ops.areaId, ann);
    await open(globex, ops.areaId, ben);
    await open(acme, interns.areaId, ivy);
    await open(acme, interns.areaId, jon);
    await open(acme, interns.areaId, una);
  }, 60_000);

  afterAll(() => world.cleanup());

  it('lets only the two parties read a thread, on the read gate', async () => {
    for (const [p, t] of each()) {
      const view = await viewThread(t.id, p.id);
      if (isParty(p, t)) {
        expect(JSON.stringify(view), `${p.name}`).toContain(t.marker);
      } else {
        expect(view, `${p.name} on ${t.candidate.name}'s thread`).toBeNull();
      }
    }
  });

  it('answers a poll for a stranger’s thread exactly like one for an id that does not exist', async () => {
    for (const p of Object.values(people)) {
      as(p);
      const unknown = await poll(random);
      expect(unknown.status).toBe(404);
      for (const t of threads) {
        const res = await poll(t.id);
        if (isParty(p, t)) {
          expect(res).toMatchObject({ status: 200, cache: 'private, no-store' });
          expect(res.body).toContain(t.marker);
        } else {
          expect(res, `${p.name} on ${t.candidate.name}'s thread`).toEqual(unknown);
        }
      }
      expect(await poll('not-a-uuid')).toEqual(unknown);
    }
  });

  it('refuses a stranger’s thread page exactly like a page that does not exist', async () => {
    for (const [p, t] of each()) {
      if (p.userType === 'ADMIN') continue;
      as(p);
      const out = await threadPage(p, t.areaId, t.id);
      if (isParty(p, t)) {
        expect(out, `${p.name}`).toContain(t.marker);
      } else {
        expect(out, `${p.name} on ${t.candidate.name}'s thread`).toBe(
          await threadPage(p, t.areaId, random),
        );
        expect(out).toBe('refused: NOT_FOUND');
      }
    }
  });

  it('has no chat page for an admin', async () => {
    as(people.admin!);
    const t = threads[0]!;
    expect(await outcome(() => SeekerChatsPage())).toMatch(/^refused: WRONG_ROLE/);
    expect(await outcome(() => CompanyChatsPage())).toMatch(/^refused: WRONG_ROLE/);
    expect(await threadPage(people.admin!, t.areaId, t.id)).toMatch(/^refused: WRONG_ROLE/);
  });

  it('does not open one of the company’s threads under another of its jobs', async () => {
    const t = threads[0]!;
    const other = areas.find((a) => a.company.id === t.company.id && a.areaId !== t.areaId)!;
    as(t.company);
    expect(await threadPage(t.company, other.areaId, t.id)).toBe('refused: NOT_FOUND');
  });

  it('shows no one a message, or another candidate’s name, from a thread that is not theirs', async () => {
    for (const p of Object.values(people)) {
      if (p.userType === 'ADMIN') continue;
      as(p);
      const surfaces: string[] = [];
      if (p.userType === 'COMPANY') {
        surfaces.push(await outcome(() => CompanyChatsPage()));
        for (const a of areas) {
          const params = Promise.resolve({ id: a.areaId });
          surfaces.push(
            await outcome(() => CompanyAreaLayout({ params, children: null })),
            await outcome(() => CompanyEveryonePage({ params }) as Promise<ReactNode>),
          );
        }
      } else {
        surfaces.push(await outcome(() => SeekerChatsPage()));
        for (const t of threads) {
          surfaces.push(
            await outcome(() => SeekerThreadPage({ params: Promise.resolve({ id: t.id }) })),
          );
        }
      }
      const seen = surfaces.join('\n');
      // The surfaces did render: they name each of the reader's own threads.
      for (const t of threads.filter((x) => isParty(p, x))) expect(seen).toContain(t.id);
      for (const t of threads.filter((x) => !isParty(p, x))) {
        expect(seen, `${p.name} saw ${t.candidate.name}'s thread`).not.toContain(t.marker);
        expect(seen).not.toContain(t.id);
      }
      if (p.userType === 'JOB_SEEKER') {
        for (const other of Object.values(people)) {
          if (other.userType !== 'JOB_SEEKER' || other.id === p.id) continue;
          // Every seeded e-mail starts with its owner's name too.
          expect(seen, `${p.name} saw ${other.name}`).not.toContain(other.name);
        }
      }
    }
  });

  it('never gives the company the e-mail of an intern with no name, on any surface', async () => {
    const t = threads.find((x) => x.candidate.id === people.una!.id)!;
    as(t.company);
    const params = Promise.resolve({ id: t.areaId });
    const seen = [
      JSON.stringify(await viewThread(t.id, t.company.id)),
      (await poll(t.id)).body,
      await threadPage(t.company, t.areaId, t.id),
      await outcome(() => CompanyAreaLayout({ params, children: null })),
    ];
    for (const surface of seen) {
      expect(surface).toContain('Job seeker');
      expect(surface).not.toContain('@x.test');
    }
    const told = await db.notification.findMany({ where: { userId: t.company.id } });
    expect(told.length).toBeGreaterThan(0);
    expect(JSON.stringify(told)).not.toContain('@x.test');
  });

  it('lets nobody but the two parties write to, leave or reopen a thread', async () => {
    const count = () =>
      db.chatThreadMessage.count({ where: { threadId: { in: threads.map((t) => t.id) } } });
    for (const [p, t] of each()) {
      if (isParty(p, t)) continue;
      as(p);
      const before = await count();
      const refused = await sendChatMessage({ threadId: t.id }, null, messageForm('intruder'));
      expect(refused).toEqual(
        await sendChatMessage({ threadId: random }, null, messageForm('intruder')),
      );
      expect(refused).toMatchObject({ ok: false });
      expect(await count(), `${p.name} wrote to ${t.candidate.name}'s thread`).toBe(before);
      const leftAt = async () =>
        (await db.chatThread.findUniqueOrThrow({ where: { id: t.id } })).candidateLeftAt;
      await leaveChat(t.id).catch(() => {});
      expect(await leftAt(), `${p.name} left ${t.candidate.name}'s thread`).toBeNull();
      const when = new Date('2026-12-01T00:00:00Z');
      await db.chatThread.update({ where: { id: t.id }, data: { candidateLeftAt: when } });
      await reopenChat(t.id).catch(() => {});
      expect(await leftAt(), `${p.name} reopened ${t.candidate.name}'s thread`).toEqual(when);
      await db.chatThread.update({ where: { id: t.id }, data: { candidateLeftAt: null } });
    }
  }, 20_000);

  it('lets only the area’s company send to everyone or start a conversation in it', async () => {
    const rows = () =>
      Promise.all([
        db.chatThreadMessage.count({
          where: { broadcastId: { not: null }, threadId: { in: threads.map((t) => t.id) } },
        }),
        db.chatThread.count({ where: { chatAreaId: { in: areas.map((a) => a.areaId) } } }),
      ]);
    const before = await rows();
    for (const p of Object.values(people)) {
      for (const a of areas) {
        if (a.company.id === p.id) continue;
        as(p);
        expect(
          await sendChatMessage({ everyoneIn: a.areaId }, null, messageForm('spam')),
        ).toMatchObject({ ok: false });
        await expect(openChatThread(a.areaId, people.zed!.id)).rejects.toThrow();
      }
    }
    as(people.acme!);
    expect(await openChatThread(areas[0]!.areaId, people.zed!.id)).toMatchObject({ ok: false });
    expect(await rows()).toEqual(before);
  });

  it('gives each open conversation of one job its own copy of a message to everyone', async () => {
    const { areaId, company } = areas[0]!;
    const marker = `everyone-${randomUUID()}`;
    as(company);
    expect(await sendChatMessage({ everyoneIn: areaId }, null, messageForm(marker))).toEqual({
      ok: true,
    });
    for (const t of threads) {
      const view = await viewThread(t.id, t.candidate.id);
      const copies = JSON.stringify(view).split(marker).length - 1;
      expect(copies, `${t.candidate.name}`).toBe(t.areaId === areaId ? 1 : 0);
    }
    as(company);
    const pane = await outcome(
      () => CompanyEveryonePage({ params: Promise.resolve({ id: areaId }) }) as Promise<ReactNode>,
    );
    expect(pane.split(marker).length - 1).toBe(1);
    expect(pane).toContain('Send to all 2 open conversations');
    for (const other of areas.filter((x) => x.areaId !== areaId)) {
      as(other.company);
      const params = Promise.resolve({ id: other.areaId });
      const otherPane = await outcome(() => CompanyEveryonePage({ params }) as Promise<ReactNode>);
      expect(otherPane).toContain('Send to all');
      expect(otherPane).not.toContain(marker);
    }
  });

  it('holds no thread message from anyone but the thread’s two parties', async () => {
    const [row] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM chat_thread_messages m
        JOIN chat_threads t ON t.id = m."threadId" JOIN chat_areas a ON a.id = t."chatAreaId"
       WHERE m."senderId" NOT IN (t."candidateId", a."companyId")`;
    expect(row!.n).toBe(0);
  });
});
