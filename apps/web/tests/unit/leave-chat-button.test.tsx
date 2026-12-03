// @vitest-environment jsdom

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Leaving or reopening refreshes the page in place, so the button the person
// pressed stays mounted and keeps keyboard focus (WCAG 2.4.3).

const m = vi.hoisted(() => ({
  leave: vi.fn(),
  reopen: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@/app/actions/chat', () => ({ leaveChat: m.leave, reopenChat: m.reopen }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: m.refresh }),
  unstable_rethrow: () => {},
}));
// The toast region is a polite live region: what it is given is announced.
vi.mock('@/lib/stores/ui', () => ({ toast: { success: m.success, error: m.error } }));

import { LeaveChatButton } from '@/app/(authenticated)/jobseeker/chats/[id]/leave-chat-button';

beforeEach(() => {
  m.leave.mockResolvedValue(undefined);
  m.reopen.mockResolvedValue(undefined);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('LeaveChatButton', () => {
  it('keeps focus on the same button through leaving and reopening, and says what happened', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LeaveChatButton threadId="t1" left={false} />);
    const button = screen.getByRole('button', { name: 'Leave chat' });
    await user.click(button);
    await waitFor(() => expect(m.refresh).toHaveBeenCalledTimes(1));
    expect(m.leave).toHaveBeenCalledWith('t1');
    expect(m.success).toHaveBeenLastCalledWith('You left the chat');

    rerender(<LeaveChatButton threadId="t1" left />);
    expect(screen.getByRole('button', { name: 'Reopen chat' })).toBe(button);
    expect(document.activeElement).toBe(button);

    await user.click(button);
    await waitFor(() => expect(m.refresh).toHaveBeenCalledTimes(2));
    expect(m.reopen).toHaveBeenCalledWith('t1');
    expect(m.success).toHaveBeenLastCalledWith('Chat reopened');
    expect(document.activeElement).toBe(button);
  });
});

it('says why a leave failed, and still re-reads the page', async () => {
  m.leave.mockRejectedValue(new Error('offline'));
  render(<LeaveChatButton threadId="t1" left={false} />);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Leave chat' }));
  await waitFor(() => expect(m.refresh).toHaveBeenCalledTimes(1));
  expect(m.error).toHaveBeenCalledWith("Couldn't leave the chat", expect.any(String));
  expect(m.success).not.toHaveBeenCalled();
});
