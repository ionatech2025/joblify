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
  /** One copy of a message the company sent to every open conversation. */
  broadcast: boolean;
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
  broadcastId: string | null;
  createdAt: Date;
  sender: PersonName;
};

type PersonName = { firstName: string | null; lastName: string | null };

/**
 * What a candidate is called in chat. Never their e-mail, which is not even
 * selected: an intern who only subscribed has not given it to the company.
 */
export function personName(u: PersonName): string {
  return [u.firstName, u.lastName].filter(Boolean).join(' ') || 'Job seeker';
}

/**
 * Newest-first rows in, chronological DTOs out.
 *
 * A thread has two senders, so both parties see the same names: the area's
 * company under its sender's name (or the company name) with the employer
 * marker, so a candidate's message can never pass as the employer's, and the
 * candidate under personName(). The server page and the poll must agree.
 */
export function toChatMessages(
  newestFirst: RawMessage[],
  area: { companyId: string; companyName: string },
): { messages: ChatMessageDTO[]; truncated: boolean } {
  const { messages, truncated } = toThreadDisplay(newestFirst);
  return {
    truncated,
    messages: messages.map((m) => {
      const name = [m.sender.firstName, m.sender.lastName].filter(Boolean).join(' ');
      const fromCompany = m.senderId === area.companyId;
      return {
        id: m.id,
        senderId: m.senderId,
        senderName: fromCompany ? name || area.companyName : personName(m.sender),
        employerName: fromCompany ? area.companyName : null,
        broadcast: m.broadcastId !== null,
        kind: m.kind,
        body: m.body,
        attachmentUrl: m.attachmentUrl,
        createdAt: m.createdAt.toISOString(),
      };
    }),
  };
}
