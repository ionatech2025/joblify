import { vi, describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// The talent directory's per-row outreach buttons. A company may seat only a
// virtual intern who subscribes to it, so the button follows that rule.

vi.mock('@/app/actions/chat', () => ({ addVirtualInternToChat: vi.fn() }));
vi.mock('@/app/actions/invitations', () => ({ inviteJobseeker: vi.fn() }));

import { InviteButtons } from '@/app/company/jobseekers/invite-buttons';

const render = (subscribed: boolean) =>
  renderToStaticMarkup(
    <InviteButtons
      jobSeekerUserId="seeker1"
      profileType="VIRTUAL_INTERN"
      subscribed={subscribed}
    />,
  );

describe('InviteButtons', () => {
  it('offers to invite, not to seat, a virtual intern who does not subscribe', () => {
    const out = render(false);
    expect(out).not.toContain('Add to VI chat');
    expect(out).toContain('Invite as VI');
  });

  it('offers to seat a virtual intern who subscribes', () => {
    expect(render(true)).toContain('Add to VI chat');
  });
});
