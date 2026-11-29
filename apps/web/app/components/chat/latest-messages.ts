import type { ChatMessageKind } from '@prisma/client';

// Chat threads page from the newest end of history: the thread pages query the
// latest LATEST_MESSAGES_TAKE messages (`orderBy createdAt desc`), and this
// helper flips that page back into chronological order for <ChatThread>.
// `truncated` — an exactly-full window — means older messages exist beyond it,
// which the pages surface as a "Showing the latest N messages" note.
export const LATEST_MESSAGES_TAKE = 100;

export function toThreadDisplay<T>(newestFirst: T[]): { messages: T[]; truncated: boolean } {
  return {
    messages: [...newestFirst].reverse(),
    truncated: newestFirst.length >= LATEST_MESSAGES_TAKE,
  };
}

/**
 * One message, as both the server render and the poll produce it.
 *
 * `createdAt` is an ISO string rather than a Date on purpose: the server page
 * and `/api/v1/chats/[id]/messages` must produce byte-identical objects, and a
 * Date does not survive JSON. <TimeStamp> accepts either.
 *
 * This module has no 'use client' directive, so the pages, the Route Handler
 * and the client components can all import from it — the same reason
 * APPLICATIONS_PAGE_CAP lives in lib/query/client.ts.
 */
export type ChatMessageDTO = {
  id: string;
  senderId: string;
  senderName: string;
  /** The company's name on messages the area's company sent, otherwise null. */
  employerName: string | null;
  kind: ChatMessageKind;
  body: string;
  attachmentUrl: string | null;
  createdAt: string;
};

/** The Prisma shape both thread pages and the Route Handler select. */
type RawMessage = {
  id: string;
  senderId: string;
  kind: ChatMessageKind;
  body: string;
  attachmentUrl: string | null;
  createdAt: Date;
  sender: { firstName: string | null; lastName: string | null; email: string };
};

/**
 * Newest-first rows in, chronological DTOs out, named for the viewer.
 *
 * A job chat is one room shared by the company and every shortlisted
 * candidate, so who is reading decides what a sender is called, and the server
 * page and the poll must agree:
 * - The area's company: its sender's name (or the company name) and the
 *   employer marker, so no candidate can pass as the employer.
 * - Read by the company: a candidate's name, or their e-mail, which the
 *   company already holds from the application.
 * - Read by a candidate: every other candidate is "Candidate". Their job hunt
 *   is not the other applicants' business. Own messages render as "You".
 */
export function toChatMessages(
  newestFirst: RawMessage[],
  viewer: { userId: string; companyId: string; companyName: string },
): { messages: ChatMessageDTO[]; truncated: boolean } {
  const { messages, truncated } = toThreadDisplay(newestFirst);
  const viewerIsCompany = viewer.userId === viewer.companyId;
  return {
    truncated,
    messages: messages.map((m) => {
      const name = [m.sender.firstName, m.sender.lastName].filter(Boolean).join(' ');
      const fromCompany = m.senderId === viewer.companyId;
      return {
        id: m.id,
        senderId: m.senderId,
        senderName: fromCompany
          ? name || viewer.companyName
          : viewerIsCompany
            ? name || m.sender.email
            : 'Candidate',
        employerName: fromCompany ? viewer.companyName : null,
        kind: m.kind,
        body: m.body,
        attachmentUrl: m.attachmentUrl,
        createdAt: m.createdAt.toISOString(),
      };
    }),
  };
}
