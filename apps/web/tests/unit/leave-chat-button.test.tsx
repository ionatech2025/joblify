// @vitest-environment jsdom

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Leaving or reopening refreshes the page in place, so the button the person
// pressed stays mounted and keeps keyboard focus (WCAG 2.4.3).

const m = vi.hoisted(() => ({ leave: vi.fn(), reopen: vi.fn(), refresh: vi.fn() }));
vi.mock('@/app/actions/chat', () => ({ leaveChat: m.leave, reopenChat: m.reopen }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: m.refresh }) }));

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
  it('keeps focus on the same button through leaving and reopening', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LeaveChatButton threadId="t1" left={false} />);
    const button = screen.getByRole('button', { name: 'Leave chat' });
    await user.click(button);
    await waitFor(() => expect(m.refresh).toHaveBeenCalledTimes(1));
    expect(m.leave).toHaveBeenCalledWith('t1');

    rerender(<LeaveChatButton threadId="t1" left />);
    expect(screen.getByRole('button', { name: 'Reopen chat' })).toBe(button);
    expect(document.activeElement).toBe(button);

    await user.click(button);
    await waitFor(() => expect(m.refresh).toHaveBeenCalledTimes(2));
    expect(m.reopen).toHaveBeenCalledWith('t1');
    expect(document.activeElement).toBe(button);
  });
});
