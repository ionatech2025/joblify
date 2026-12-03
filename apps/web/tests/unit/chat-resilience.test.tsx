// @vitest-environment jsdom

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { Component, type ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatComposer } from '@/app/components/chat/chat-composer';
import { ChatThread } from '@/app/components/chat/chat-thread';
import { ChatThreadLive } from '@/app/components/chat/chat-thread-live';
import { CHAT_MAX_BACKOFF_MS, CHAT_POLL_MS, chatPollDelay } from '@/lib/query/chat';
import type { ChatMessageDTO } from '@/app/components/chat/latest-messages';

const send = vi.hoisted(() => vi.fn());
vi.mock('@/app/actions/chat', () => ({ sendChatMessage: send }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ refresh }),
}));

function withQuery(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

class Boundary extends Component<{ children: ReactNode }, { caught: boolean }> {
  state = { caught: false };
  static getDerivedStateFromError() {
    return { caught: true };
  }
  render() {
    return this.state.caught ? <p>boundary caught</p> : this.props.children;
  }
}

const TO = { threadId: 'thread_1' };

const message: ChatMessageDTO = {
  id: 'm1',
  senderId: 'company_1',
  senderName: 'Acme',
  employerName: 'Acme',
  broadcast: false,
  kind: 'TEXT',
  body: 'Welcome to the chat.',
  attachmentUrl: null,
  createdAt: '2026-10-01T09:00:00.000Z',
};

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  );
});

afterEach(() => {
  cleanup();
  send.mockReset();
  refresh.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ChatThread', () => {
  it('is a named log region, so polled-in messages are announced', () => {
    render(<ChatThread currentUserId="seeker_1" messages={[message]} />);
    const log = screen.getByRole('log', { name: 'Messages' });
    expect(log.textContent).toContain('Welcome to the chat.');
  });

  it('keeps the log region when empty, so the first message is announced too', () => {
    render(<ChatThread currentUserId="seeker_1" messages={[]} />);
    expect(screen.getByRole('log', { name: 'Messages' }).textContent).toContain('No messages yet');
  });

  it("marks the employer's messages with the company name", () => {
    render(
      <ChatThread
        currentUserId="seeker_1"
        messages={[{ ...message, senderName: 'Jane Okello', employerName: 'Acme Inc.' }]}
      />,
    );
    expect(screen.getByText('Employer · Acme Inc.')).toBeDefined();
  });

  it("gives a candidate's message no employer marker", () => {
    render(
      <ChatThread
        currentUserId="company_1"
        messages={[
          { ...message, senderId: 'seeker_1', senderName: 'Ada Lovelace', employerName: null },
        ]}
      />,
    );
    expect(screen.getByText('Ada Lovelace')).toBeDefined();
    expect(screen.queryByText(/Employer/)).toBeNull();
  });

  it('says which messages went to everyone', () => {
    render(
      <ChatThread
        currentUserId="seeker_1"
        messages={[message, { ...message, id: 'm2', broadcast: true }]}
      />,
    );
    expect(screen.getAllByText('Sent to everyone')).toHaveLength(1);
  });
});

describe('ChatComposer', () => {
  const types = () =>
    [...(screen.getByRole('combobox', { name: 'Type' }) as HTMLSelectElement).options].map(
      (o) => o.value,
    );

  it('lets a candidate share material but not send interview details', () => {
    render(withQuery(<ChatComposer to={TO} />));
    expect(types()).toEqual(['TEXT', 'MATERIAL']);
  });

  it('offers the employer every message type', () => {
    render(withQuery(<ChatComposer to={TO} asEmployer />));
    expect(types()).toEqual(['TEXT', 'MATERIAL', 'INTERVIEW_DETAILS']);
  });

  it('refreshes the page after a message to everyone, which lands in a server-rendered pane', async () => {
    send.mockResolvedValue({ ok: true });
    const to = { everyoneIn: 'area_1' };
    render(withQuery(<ChatComposer to={to} asEmployer submitLabel="Send to all 2" />));
    await userEvent.type(screen.getByRole('textbox', { name: /message/i }), 'Hello all');
    await userEvent.click(screen.getByRole('button', { name: 'Send to all 2' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]![0]).toEqual(to);
  });

  it('turns a thrown send into an inline error and keeps the typed message', async () => {
    send.mockRejectedValue(new Error('fetch failed'));
    render(withQuery(<ChatComposer to={TO} />));
    const body = screen.getByRole('textbox', { name: /message/i });
    await userEvent.type(body, 'Is the interview still on Friday?');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/wasn.t sent/);
    expect((body as HTMLTextAreaElement).value).toBe('Is the interview still on Friday?');
  });

  it('still lets a sign-in redirect through instead of swallowing it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    send.mockRejectedValue(
      Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;push;/sign-in;307;' }),
    );
    render(
      withQuery(
        <Boundary>
          <ChatComposer to={TO} />
        </Boundary>,
      ),
    );
    await userEvent.type(screen.getByRole('textbox', { name: /message/i }), 'hello');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('boundary caught')).toBeDefined();
  });
});

describe('chatPollDelay', () => {
  const now = 1_000_000_000;
  const failing = (status: number, sinceLastGood: number) => ({
    status: 'error',
    error: { status },
    dataUpdatedAt: now - sinceLastGood,
  });

  it('polls at the normal rate while healthy', () => {
    expect(chatPollDelay({ status: 'success', error: null, dataUpdatedAt: now }, now)).toBe(
      CHAT_POLL_MS,
    );
  });

  it('backs off while failing, up to a cap', () => {
    expect(chatPollDelay(failing(500, 5_000), now)).toBe(CHAT_POLL_MS);
    expect(chatPollDelay(failing(500, 40_000), now)).toBe(40_000);
    expect(chatPollDelay(failing(500, 60 * 60_000), now)).toBe(CHAT_MAX_BACKOFF_MS);
  });

  it('stops polling once access to the chat is gone', () => {
    expect(chatPollDelay(failing(404, 10_000), now)).toBe(false);
  });

  it('keeps retrying a 401, which an expired session token also produces', () => {
    expect(chatPollDelay(failing(401, 20_000), now)).toBe(20_000);
  });
});

describe('ChatThreadLive', () => {
  const initial = { messages: [message], truncated: false };

  it('says so when it lost access, and keeps the messages it has', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
    render(withQuery(<ChatThreadLive threadId="thread_1" currentUserId="u1" initial={initial} />));
    await screen.findByText('You no longer have access to this chat.');
    expect(screen.getByRole('status').textContent).toBe('You no longer have access to this chat.');
    expect(screen.getByText('Welcome to the chat.')).toBeDefined();
  });

  it('says it is retrying when a refresh fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 500 })),
    );
    render(withQuery(<ChatThreadLive threadId="thread_1" currentUserId="u1" initial={initial} />));
    await screen.findByText(/Couldn.t refresh messages\. Retrying…/);
    expect(screen.getByRole('status').textContent).toMatch(/Retrying/);
  });

  it('shows nothing while refreshes succeed', () => {
    render(withQuery(<ChatThreadLive threadId="thread_1" currentUserId="u1" initial={initial} />));
    expect(screen.getByRole('status').textContent).toBe('');
  });
});
