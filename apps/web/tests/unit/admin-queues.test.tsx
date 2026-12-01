// @vitest-environment jsdom

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VerificationQueue, type PendingCompany } from '@/app/admin/verification-queue';
import { JobReportsQueue, type OpenReport } from '@/app/admin/job-reports';
import { VerifiedCompanies, type VerifiedCompany } from '@/app/admin/verified-companies';

const m = vi.hoisted(() => ({
  verifyCompany: vi.fn(),
  resolveJobReport: vi.fn(),
  revokeCompanyVerification: vi.fn(),
  requireRole: vi.fn(),
  companyFindMany: vi.fn(),
  reportFindMany: vi.fn(),
  userCount: vi.fn(),
  jobCount: vi.fn(),
}));
vi.mock('@/app/actions/admin', () => ({
  verifyCompany: m.verifyCompany,
  resolveJobReport: m.resolveJobReport,
  revokeCompanyVerification: m.revokeCompanyVerification,
}));
vi.mock('@/lib/auth', () => ({ requireRole: m.requireRole }));
vi.mock('@/lib/db', () => ({
  db: {
    companyProfile: { findMany: m.companyFindMany },
    jobReport: { findMany: m.reportFindMany },
    user: { count: m.userCount },
    jobPost: { count: m.jobCount },
  },
}));

const UPDATED_AT = '2026-11-02T10:00:00.000Z';

const company = (id: string, name: string): PendingCompany => ({
  id,
  companyName: name,
  industry: 'TECHNOLOGY',
  companySize: 'SIZE_11_50',
  description: `${name} builds warehouse robots.`,
  website: `https://${id}.example`,
  address: 'Plot 4, Kampala Road',
  phone: '+256700000001',
  contactPersonName: 'Grace Achieng',
  contactPersonPosition: 'Founder',
  createdAt: '2026-11-01T09:00:00.000Z',
  updatedAt: UPDATED_AT,
  rejectionReason: null,
});

const report = (id: string, title: string): OpenReport => ({
  id,
  reason: 'SCAM',
  details: null,
  createdAt: '2026-11-01T09:00:00.000Z',
  jobTitle: title,
  jobSlug: id,
  companyName: 'Shady LLC',
  companyVerified: true,
});

const verified = (id: string, name: string): VerifiedCompany => ({
  id,
  companyName: name,
  slug: id,
  updatedAt: UPDATED_AT,
  reviewedAt: '2026-10-01T09:00:00.000Z',
  liveJobs: 3,
});

function withHeading(ui: React.ReactNode) {
  return (
    <>
      <h2 id="queue-heading" tabIndex={-1}>
        Queue
      </h2>
      {ui}
    </>
  );
}

beforeEach(() => {
  m.verifyCompany.mockResolvedValue({ ok: true, data: undefined });
  m.resolveJobReport.mockResolvedValue({ ok: true, data: undefined });
  m.revokeCompanyVerification.mockResolvedValue({ ok: true, data: undefined });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('VerificationQueue', () => {
  it('shows what an admin checks before vouching for a company', () => {
    render(<VerificationQueue headingId="queue-heading" initial={[company('a', 'Acme')]} />);
    expect(screen.getByText('Acme builds warehouse robots.')).toBeDefined();
    expect(screen.getByText('Grace Achieng, Founder')).toBeDefined();
    expect(screen.getByText('+256700000001')).toBeDefined();
    expect(screen.getByText('Plot 4, Kampala Road')).toBeDefined();
    expect(screen.getByRole('link', { name: 'a.example' }).getAttribute('href')).toBe(
      'https://a.example',
    );
  });

  it('shows why a resubmitted company was rejected before, and nothing for a first submission', () => {
    render(
      <VerificationQueue
        headingId="queue-heading"
        initial={[
          { ...company('a', 'Acme'), rejectionReason: 'Website does not resolve' },
          company('b', 'Beta'),
        ]}
      />,
    );
    expect(screen.getAllByText(/previously rejected/i)).toHaveLength(1);
    const note = screen.getByText(/previously rejected/i).closest('p')!;
    expect(note.textContent).toBe('Previously rejected: Website does not resolve');
    expect(note.closest('tr')!.textContent).toContain('Acme');
  });

  it('asks for a reason before rejecting, then moves focus to the next row', async () => {
    const user = userEvent.setup();
    render(
      withHeading(
        <VerificationQueue
          headingId="queue-heading"
          initial={[company('a', 'Acme'), company('b', 'Beta')]}
        />,
      ),
    );
    await user.click(screen.getAllByRole('button', { name: 'Reject' })[0]!);
    const reason = screen.getByRole('textbox', { name: 'Reason for rejecting Acme' });
    expect(document.activeElement).toBe(reason);
    const form = within(reason.closest('form')!);

    await user.click(form.getByRole('button', { name: 'Reject' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enter a reason.');
    expect(m.verifyCompany).not.toHaveBeenCalled();

    await user.type(reason, 'Website does not resolve');
    await user.click(form.getByRole('button', { name: 'Reject' }));
    expect(m.verifyCompany).toHaveBeenCalledWith(
      'a',
      { status: 'REJECTED', reason: 'Website does not resolve' },
      UPDATED_AT,
    );
    expect(screen.queryByText('Acme')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Verify' }));
    expect(within(document.activeElement!.closest('tr')!).getByText('Beta')).toBeDefined();
  });

  it('returns focus to Reject when the reason is cancelled', async () => {
    const user = userEvent.setup();
    render(<VerificationQueue headingId="queue-heading" initial={[company('a', 'Acme')]} />);
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reject' }));
  });

  it('moves focus to the list heading when the last company is decided', async () => {
    const user = userEvent.setup();
    render(
      withHeading(<VerificationQueue headingId="queue-heading" initial={[company('a', 'Acme')]} />),
    );
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(m.verifyCompany).toHaveBeenCalledWith('a', { status: 'VERIFIED' }, UPDATED_AT);
    expect(screen.getByText('Verification queue is clear')).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Queue' }));
  });

  it('puts the row back and says why when the server refuses', async () => {
    const user = userEvent.setup();
    m.verifyCompany.mockResolvedValue({
      ok: false,
      error:
        'This company changed or was reviewed since you loaded the queue. Reload to see the latest.',
    });
    render(<VerificationQueue headingId="queue-heading" initial={[company('a', 'Acme')]} />);
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed or was reviewed/);
    expect(screen.getByText('Acme')).toBeDefined();
  });
});

describe('JobReportsQueue', () => {
  it('requires a reason to remove a job and focuses the next report', async () => {
    const user = userEvent.setup();
    render(
      withHeading(
        <JobReportsQueue
          headingId="queue-heading"
          initial={[report('r1', 'Fake Data Entry'), report('r2', 'Easy Money')]}
        />,
      ),
    );
    await user.click(screen.getAllByRole('button', { name: 'Remove job' })[0]!);
    const reason = screen.getByRole('textbox', { name: 'Reason for removing Fake Data Entry' });
    await user.type(reason, 'Asks for a registration fee');
    await user.click(within(reason.closest('form')!).getByRole('button', { name: 'Remove job' }));
    expect(m.resolveJobReport).toHaveBeenCalledWith('r1', {
      outcome: 'ACTIONED',
      reason: 'Asks for a registration fee',
    });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Dismiss' }));
    expect(within(document.activeElement!.closest('tr')!).getByText('Easy Money')).toBeDefined();
  });

  it('can revoke the company along with the job, with the same reason', async () => {
    const user = userEvent.setup();
    render(
      <JobReportsQueue headingId="queue-heading" initial={[report('r1', 'Fake Data Entry')]} />,
    );
    await user.click(screen.getByRole('button', { name: 'Remove job' }));
    const reason = screen.getByRole('textbox', { name: 'Reason for removing Fake Data Entry' });
    await user.type(reason, 'Asks for a registration fee');
    await user.click(screen.getByRole('checkbox', { name: /also revoke shady llc/i }));
    await user.click(within(reason.closest('form')!).getByRole('button', { name: 'Remove job' }));
    expect(m.resolveJobReport).toHaveBeenCalledWith('r1', {
      outcome: 'ACTIONED',
      reason: 'Asks for a registration fee',
      revokeCompany: true,
    });
  });

  it('offers no revocation for a company that is not verified', async () => {
    const user = userEvent.setup();
    render(
      <JobReportsQueue
        headingId="queue-heading"
        initial={[{ ...report('r1', 'Fake Data Entry'), companyVerified: false }]}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Remove job' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('focuses the previous report when the last row is dismissed', async () => {
    const user = userEvent.setup();
    render(
      <JobReportsQueue
        headingId="queue-heading"
        initial={[report('r1', 'Fake Data Entry'), report('r2', 'Easy Money')]}
      />,
    );
    await user.click(screen.getAllByRole('button', { name: 'Dismiss' })[1]!);
    expect(m.resolveJobReport).toHaveBeenCalledWith('r2', { outcome: 'DISMISSED' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Dismiss' }));
    expect(
      within(document.activeElement!.closest('tr')!).getByText('Fake Data Entry'),
    ).toBeDefined();
  });
});

describe('VerifiedCompanies', () => {
  it('revokes a company with a reason bound to the version the admin saw', async () => {
    const user = userEvent.setup();
    render(
      withHeading(
        <VerifiedCompanies
          headingId="queue-heading"
          initial={[verified('a', 'Acme'), verified('b', 'Beta')]}
        />,
      ),
    );
    expect(within(screen.getByText('Acme').closest('tr')!).getByText('3')).toBeDefined();
    await user.click(screen.getAllByRole('button', { name: 'Revoke' })[0]!);
    const reason = screen.getByRole('textbox', { name: 'Reason for revoking Acme' });
    await user.click(within(reason.closest('form')!).getByRole('button', { name: 'Revoke' }));
    expect(m.revokeCompanyVerification).not.toHaveBeenCalled();

    await user.type(reason, 'Charges applicants a training fee');
    await user.click(within(reason.closest('form')!).getByRole('button', { name: 'Revoke' }));
    expect(m.revokeCompanyVerification).toHaveBeenCalledWith(
      'a',
      'Charges applicants a training fee',
      UPDATED_AT,
    );
    expect(screen.queryByText('Acme')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Revoke' }));
  });

  it('puts the company back and says why when the server refuses', async () => {
    const user = userEvent.setup();
    m.revokeCompanyVerification.mockResolvedValue({
      ok: false,
      error:
        'This company changed or was reviewed since you loaded the page. Reload to see the latest.',
    });
    render(<VerifiedCompanies headingId="queue-heading" initial={[verified('a', 'Acme')]} />);
    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    await user.type(screen.getByRole('textbox'), 'Scam');
    await user.click(
      within(screen.getByRole('textbox').closest('form')!).getByRole('button', { name: 'Revoke' }),
    );
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed or was reviewed/);
    expect(screen.getByText('Acme')).toBeDefined();
  });
});

// A refused or failed decision puts the row back; the reason the admin typed
// has to come back with it, not be retyped from memory.
describe('a failed decision keeps the typed reason', () => {
  const FAULT = Object.assign(new Error('An error occurred in the Server Components render.'), {
    digest: '1',
  });

  it('when rejecting a company', async () => {
    const user = userEvent.setup();
    m.verifyCompany.mockRejectedValue(FAULT);
    render(<VerificationQueue headingId="queue-heading" initial={[company('a', 'Acme')]} />);
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await user.type(screen.getByRole('textbox'), 'Website does not resolve');
    await user.click(
      within(screen.getByRole('textbox').closest('form')!).getByRole('button', { name: 'Reject' }),
    );

    expect((await screen.findByRole('alert')).textContent).toMatch(/try again/i);
    const reason = screen.getByRole('textbox', { name: 'Reason for rejecting Acme' });
    expect((reason as HTMLTextAreaElement).value).toBe('Website does not resolve');
  });

  it('when revoking a company', async () => {
    const user = userEvent.setup();
    m.revokeCompanyVerification.mockResolvedValue({ ok: false, error: 'Reload the page.' });
    render(<VerifiedCompanies headingId="queue-heading" initial={[verified('a', 'Acme')]} />);
    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    await user.type(screen.getByRole('textbox'), 'Charges a training fee');
    await user.click(
      within(screen.getByRole('textbox').closest('form')!).getByRole('button', { name: 'Revoke' }),
    );

    expect((await screen.findByRole('alert')).textContent).toBe('Reload the page.');
    const reason = screen.getByRole('textbox', { name: 'Reason for revoking Acme' });
    expect((reason as HTMLTextAreaElement).value).toBe('Charges a training fee');
  });

  it('when removing a reported job, with the revocation still ticked', async () => {
    const user = userEvent.setup();
    m.resolveJobReport.mockRejectedValue(FAULT);
    render(
      <JobReportsQueue headingId="queue-heading" initial={[report('r1', 'Fake Data Entry')]} />,
    );
    await user.click(screen.getByRole('button', { name: 'Remove job' }));
    await user.type(screen.getByRole('textbox'), 'Asks for a registration fee');
    await user.click(screen.getByRole('checkbox', { name: /also revoke shady llc/i }));
    await user.click(
      within(screen.getByRole('textbox').closest('form')!).getByRole('button', {
        name: 'Remove job',
      }),
    );

    const reason = await screen.findByRole('textbox', {
      name: 'Reason for removing Fake Data Entry',
    });
    expect((reason as HTMLTextAreaElement).value).toBe('Asks for a registration fee');
    expect(
      (screen.getByRole('checkbox', { name: /also revoke shady llc/i }) as HTMLInputElement)
        .checked,
    ).toBe(true);
  });
});

describe('AdminPage', () => {
  it('lists each platform metric term before its value, and passes the owner phone and reviewed version to the queue', async () => {
    m.requireRole.mockResolvedValue({ id: 'admin1' });
    const { createdAt, updatedAt, phone, ...rest } = company('a', 'Acme');
    m.companyFindMany
      .mockResolvedValueOnce([
        {
          ...rest,
          createdAt: new Date(createdAt),
          updatedAt: new Date(updatedAt),
          user: { phone },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'v1',
          companyName: 'Verified Co',
          slug: 'verified-co',
          updatedAt: new Date(UPDATED_AT),
          reviewedAt: null,
          user: { _count: { jobsPosted: 2 } },
        },
      ]);
    m.reportFindMany.mockResolvedValue([]);
    m.userCount.mockResolvedValue(1200);
    m.jobCount.mockResolvedValue(30);
    const { default: AdminPage } = await import('@/app/admin/page');
    const { container } = render(await AdminPage());

    const pairs = [...container.querySelectorAll('dl')[0]!.children].map((div) =>
      [...div.children].map((el) => `${el.tagName}:${el.textContent}`),
    );
    expect(pairs[0]).toEqual(['DT:Jobseekers', 'DD:1,200']);
    expect(screen.getByText('+256700000001')).toBeDefined();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Verify' }));
    expect(m.verifyCompany).toHaveBeenCalledWith('a', { status: 'VERIFIED' }, UPDATED_AT);
    expect(within(screen.getByText('Verified Co').closest('tr')!).getByText('2')).toBeDefined();
  });
});
