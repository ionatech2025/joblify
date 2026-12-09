// @vitest-environment jsdom
//
// Every client form and button that calls a Server Action, failed the four
// ways Next delivers a failure to the client in production:
//
//   fault       a thrown error, as the redacted paragraph with a digest
//   connection  a dropped connection, as fetch's TypeError
//   reason      an expected failure the action returned ({ ok: false })
//   redirect    an expired session's sign-in, or a success that navigates,
//               as a rejected NEXT_REDIRECT
//
// What a person sees is read off the page, toasts included.

import { describe, it, expect, afterEach, beforeEach, vi, type Mock } from 'vitest';
import { Component, type ReactElement, type ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type * as Navigation from 'next/navigation';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/app/components/ui/toaster';
import { useUiStore } from '@/lib/stores/ui';
import { ReportJob } from '@/app/(marketing)/jobs/[slug]/report-job';
import { SaveButton } from '@/app/(marketing)/jobs/[slug]/save-button';
import { SubscribeToggle } from '@/app/(marketing)/companies/[slug]/subscribe-toggle';
import { SaveSearchButton } from '@/app/(marketing)/jobs/save-search-button';
import { SavedList } from '@/app/(authenticated)/jobseeker/saved/saved-list';
import { SavedSearchList } from '@/app/(authenticated)/jobseeker/saved/saved-search-list';
import { InvitationActions } from '@/app/(authenticated)/jobseeker/subscriptions/invitation-actions';
import { UnsubscribeButton } from '@/app/(authenticated)/jobseeker/subscriptions/unsubscribe-button';
import { ResumeManager } from '@/app/(authenticated)/jobseeker/resumes/resume-manager';
import { ApplicationsList } from '@/app/(authenticated)/jobseeker/applications/applications-list';
import { WithdrawButton } from '@/app/(authenticated)/jobseeker/applications/[id]/withdraw-button';
import { DigestPreference } from '@/app/(authenticated)/jobseeker/notifications/digest-preference';
import { ChatAreaButton } from '@/app/company/chats/chat-area-button';
import { StartChatButton } from '@/app/company/chats/[id]/start-chat-button';
import { InviteButtons } from '@/app/company/jobseekers/invite-buttons';
import { ShareJobForm } from '@/app/company/jobseekers/share-job-form';
import { PostJobForm } from '@/app/company/jobs/new/post-job-form';
import { EditJobForm } from '@/app/company/jobs/[id]/edit/edit-job-form';
import { ApplicantsBoard } from '@/app/company/applicants/[jobId]/applicants-board';
import { VerificationQueue } from '@/app/admin/verification-queue';
import { VerifiedCompanies } from '@/app/admin/verified-companies';
import { JobReportsQueue } from '@/app/admin/job-reports';
import { usePostJobDraftStore } from '@/lib/stores/post-job-draft';

const m = vi.hoisted(() => ({
  reportJob: vi.fn(),
  toggleSavedJob: vi.fn(),
  subscribeToCompany: vi.fn(),
  unsubscribeFromCompany: vi.fn(),
  saveSearch: vi.fn(),
  deleteSavedSearch: vi.fn(),
  respondToInvitation: vi.fn(),
  inviteJobseeker: vi.fn(),
  deleteResume: vi.fn(),
  withdrawApplication: vi.fn(),
  setDigestOptIn: vi.fn(),
  openVirtualInternChatArea: vi.fn(),
  openChatThread: vi.fn(),
  shareJobWithJobseeker: vi.fn(),
  postJob: vi.fn(),
  updateJob: vi.fn(),
  archiveJob: vi.fn(),
  updateApplicantStatus: vi.fn(),
  saveApplicantNote: vi.fn(),
  verifyCompany: vi.fn(),
  revokeCompanyVerification: vi.fn(),
  resolveJobReport: vi.fn(),
}));
vi.mock('@/app/actions/report-job', () => ({ reportJob: m.reportJob }));
vi.mock('@/app/actions/saved-jobs', () => ({ toggleSavedJob: m.toggleSavedJob }));
vi.mock('@/app/actions/subscriptions', () => ({
  subscribeToCompany: m.subscribeToCompany,
  unsubscribeFromCompany: m.unsubscribeFromCompany,
}));
vi.mock('@/app/actions/saved-searches', () => ({
  saveSearch: m.saveSearch,
  deleteSavedSearch: m.deleteSavedSearch,
}));
vi.mock('@/app/actions/invitations', () => ({
  respondToInvitation: m.respondToInvitation,
  inviteJobseeker: m.inviteJobseeker,
}));
vi.mock('@/app/actions/uploads', () => ({
  deleteResume: m.deleteResume,
  registerResume: vi.fn(),
  uploadResumeDirect: vi.fn(),
}));
vi.mock('@/app/actions/apply', () => ({ withdrawApplication: m.withdrawApplication }));
vi.mock('@/app/actions/email-preferences', () => ({ setDigestOptIn: m.setDigestOptIn }));
vi.mock('@/app/actions/chat', () => ({
  openVirtualInternChatArea: m.openVirtualInternChatArea,
  openJobChatArea: vi.fn(),
  openChatThread: m.openChatThread,
  addVirtualInternToChat: vi.fn(),
}));
vi.mock('@/app/actions/share-job', () => ({ shareJobWithJobseeker: m.shareJobWithJobseeker }));
vi.mock('@/app/actions/post-job', () => ({
  postJob: m.postJob,
  updateJob: m.updateJob,
  archiveJob: m.archiveJob,
}));
vi.mock('@/app/actions/update-applicant-status', () => ({
  updateApplicantStatus: m.updateApplicantStatus,
  saveApplicantNote: m.saveApplicantNote,
}));
vi.mock('@/app/actions/admin', () => ({
  verifyCompany: m.verifyCompany,
  revokeCompanyVerification: m.revokeCompanyVerification,
  resolveJobReport: m.resolveJobReport,
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof Navigation>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const REDACTED_PARAGRAPH =
  'An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details. A digest property is included on this error instance which may provide additional details about the nature of the error.';

const DIGEST = '2817380120';
const failures = {
  fault: () => Object.assign(new Error(REDACTED_PARAGRAPH), { digest: DIGEST }),
  connection: () => new TypeError('Failed to fetch'),
  redirect: () =>
    Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;push;/sign-in;307;' }),
};
const REASON = 'A reason only the server knows.';
// The digest value, not the word: the digest toggle's own label says "digest".
const NEVER_SHOWN = ['Server Components', 'NEXT_REDIRECT', 'Failed to fetch', DIGEST];

class Boundary extends Component<{ children: ReactNode }, { caught: boolean }> {
  state = { caught: false };
  static getDerivedStateFromError() {
    return { caught: true };
  }
  render() {
    return this.state.caught ? <p>navigated away</p> : this.props.children;
  }
}

type Case = {
  name: string;
  action: Mock;
  /** The action returns an ActionResult, so it can hand back a reason. */
  returns: boolean;
  /** Called outside a transition: a rethrown redirect is Next's to handle, not a boundary's. */
  noBoundary?: boolean;
  ui: () => ReactElement;
  run: (user: UserEvent) => Promise<void>;
};

const UPDATED_AT = '2026-11-02T10:00:00.000Z';
const savedJob = {
  title: 'Backend Engineer',
  description: 'Build and run the payments API. '.repeat(3),
  requirements: '',
  industry: 'TECHNOLOGY' as const,
  jobType: 'FULL_TIME' as const,
  experienceLevel: 'MID' as const,
  workMode: 'REMOTE' as const,
  location: 'Kampala',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: 'USD',
  salaryPeriod: 'YEAR' as const,
  locationCountry: 'UG',
  applicationDeadline: '',
  publish: true,
  createChatArea: false,
};
const applicant = {
  id: 'a',
  status: 'SUBMITTED' as const,
  appliedAt: '2026-11-01T00:00:00.000Z',
  matchScore: null,
  coverLetter: null,
  recruiterNotes: null,
  resumeUrl: '/api/v1/resumes/a/file',
  seeker: { id: 's-a', firstName: 'Ada', lastName: null, email: 'a@x.test', headline: null },
};

const click = (name: string | RegExp) => (user: UserEvent) =>
  user.click(screen.getByRole('button', { name }));

const cases: Case[] = [
  {
    name: 'report job',
    action: m.reportJob,
    returns: true,
    ui: () => <ReportJob jobPostId="job_1" />,
    run: async (user) => {
      await user.click(screen.getByRole('button', { name: 'Report this job' }));
      await user.click(screen.getByRole('button', { name: 'Send report' }));
    },
  },
  {
    name: 'save job',
    action: m.toggleSavedJob,
    returns: true,
    ui: () => <SaveButton jobId="job_1" initialSaved={false} />,
    run: click('Save job'),
  },
  {
    name: 'follow company',
    action: m.subscribeToCompany,
    returns: true,
    ui: () => (
      <SubscribeToggle companyUserId="c1" profileType="EMPLOYABLE" initialSubscribed={false} />
    ),
    run: click('Subscribe as employable'),
  },
  {
    name: 'unfollow company',
    action: m.unsubscribeFromCompany,
    returns: false,
    ui: () => <UnsubscribeButton companyId="c1" profileType="EMPLOYABLE" companyName="Acme" />,
    run: click('Unsubscribe'),
  },
  {
    name: 'save search',
    action: m.saveSearch,
    returns: true,
    ui: () => <SaveSearchButton query="go developer" />,
    run: click('Save search'),
  },
  {
    name: 'remove a saved job',
    action: m.toggleSavedJob,
    returns: true,
    ui: () => (
      <SavedList
        focusFallbackId="none"
        initial={[
          {
            id: 'job_1',
            slug: 'backend',
            title: 'Backend Engineer',
            company: 'Acme',
            location: null,
            availability: 'open',
          },
        ]}
      />
    ),
    run: click('Remove Backend Engineer from saved'),
  },
  {
    name: 'delete a saved search',
    action: m.deleteSavedSearch,
    returns: false,
    ui: () => (
      <SavedSearchList focusFallbackId="none" initial={[{ id: 's1', label: 'Go', query: 'go' }]} />
    ),
    run: click('Delete saved search Go'),
  },
  {
    name: 'answer an invitation',
    action: m.respondToInvitation,
    returns: true,
    ui: () => <InvitationActions invitationId="inv_1" />,
    run: click('Accept'),
  },
  {
    name: 'delete a résumé',
    action: m.deleteResume,
    returns: false,
    noBoundary: true,
    ui: () => (
      <ResumeManager
        userId="u1"
        returnTo={null}
        initialResumes={[
          {
            id: 'r1',
            title: 'cv.pdf',
            parsed: true,
            parseFailed: false,
            createdAt: '2026-11-01T00:00:00.000Z',
          },
        ]}
      />
    ),
    run: click('Delete cv.pdf'),
  },
  {
    name: 'withdraw an application',
    action: m.withdrawApplication,
    returns: true,
    noBoundary: true,
    ui: () => (
      <QueryClientProvider client={new QueryClient()}>
        <ApplicationsList
          userId="u1"
          total={1}
          initialData={[
            {
              id: 'app_1',
              jobPostId: 'job_1',
              jobTitle: 'Backend Engineer',
              companyName: 'Acme',
              status: 'SUBMITTED',
              appliedAt: '2026-11-01T00:00:00.000Z',
              matchScore: null,
            },
          ]}
        />
      </QueryClientProvider>
    ),
    run: click('Withdraw'),
  },
  {
    name: 'withdraw from the application page',
    action: m.withdrawApplication,
    returns: true,
    noBoundary: true,
    ui: () => (
      <QueryClientProvider client={new QueryClient()}>
        <WithdrawButton
          userId="u1"
          application={{ id: 'app_1', status: 'SUBMITTED', jobTitle: 'Backend Engineer' }}
          focusAfterId="none"
        />
      </QueryClientProvider>
    ),
    run: click('Withdraw application'),
  },
  {
    name: 'switch the daily digest',
    action: m.setDigestOptIn,
    returns: true,
    ui: () => <DigestPreference initialOptIn={false} addressSuppressed={false} />,
    run: (user) => user.click(screen.getByRole('checkbox', { name: /daily digest/i })),
  },
  {
    name: 'create a chat area',
    action: m.openVirtualInternChatArea,
    returns: false,
    ui: () => <ChatAreaButton kind="virtual-intern" />,
    run: click('Create virtual-intern chat area'),
  },
  {
    name: 'start a conversation',
    action: m.openChatThread,
    returns: true,
    ui: () => <StartChatButton chatAreaId="ca1" candidateId="u1" name="Ada" />,
    run: click('Start a chat with Ada'),
  },
  {
    name: 'invite a jobseeker',
    action: m.inviteJobseeker,
    returns: true,
    ui: () => <InviteButtons jobSeekerUserId="u1" profileType="EMPLOYABLE" subscribed={false} />,
    run: click('Invite as employable'),
  },
  {
    name: 'share a job',
    action: m.shareJobWithJobseeker,
    returns: true,
    ui: () => <ShareJobForm jobSeekerUserId="u1" publishedJobs={[{ id: 'job_1', title: 'Go' }]} />,
    run: async (user) => {
      await user.selectOptions(screen.getByRole('combobox'), 'job_1');
      await user.click(screen.getByRole('button', { name: 'Share' }));
    },
  },
  {
    name: 'post a job',
    action: m.postJob,
    returns: true,
    ui: () => <PostJobForm />,
    run: async (user) => {
      await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Backend Engineer');
      await user.type(screen.getByRole('textbox', { name: 'Description' }), 'x'.repeat(60));
      await user.type(screen.getByRole('textbox', { name: 'Country' }), 'UG');
      await user.click(screen.getByRole('button', { name: 'Post job' }));
    },
  },
  {
    name: 'save a job edit',
    action: m.updateJob,
    returns: true,
    ui: () => <EditJobForm jobId="job_1" status="PUBLISHED" initial={savedJob} />,
    run: async (user) => {
      await user.type(screen.getByRole('textbox', { name: 'Title' }), ' II');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
    },
  },
  {
    name: 'delete a job',
    action: m.archiveJob,
    returns: true,
    ui: () => <EditJobForm jobId="job_1" status="PUBLISHED" initial={savedJob} />,
    run: click(/^delete$/i),
  },
  {
    name: 'move an applicant',
    action: m.updateApplicantStatus,
    returns: true,
    ui: () => <ApplicantsBoard applications={[applicant]} showClosed={false} />,
    run: click('Advance Ada to Viewed'),
  },
  {
    name: 'save an applicant note',
    action: m.saveApplicantNote,
    returns: false,
    ui: () => <ApplicantsBoard applications={[applicant]} showClosed={false} />,
    run: async (user) => {
      await user.type(screen.getByRole('textbox', { name: 'Notes for Ada' }), 'Strong Go');
      await user.tab();
    },
  },
  {
    name: 'verify a company',
    action: m.verifyCompany,
    returns: true,
    ui: () => (
      <VerificationQueue
        headingId="h"
        initial={[
          {
            id: 'c1',
            companyName: 'Acme',
            industry: 'TECHNOLOGY',
            companySize: 'SIZE_11_50',
            description: 'Robots.',
            website: null,
            address: null,
            phone: null,
            contactPersonName: null,
            contactPersonPosition: null,
            createdAt: UPDATED_AT,
            updatedAt: UPDATED_AT,
            rejectionReason: null,
          },
        ]}
      />
    ),
    run: click('Verify'),
  },
  {
    name: 'revoke a company',
    action: m.revokeCompanyVerification,
    returns: true,
    ui: () => (
      <VerifiedCompanies
        headingId="h"
        initial={[
          {
            id: 'c1',
            companyName: 'Acme',
            slug: 'acme',
            updatedAt: UPDATED_AT,
            reviewedAt: null,
            liveJobs: 1,
          },
        ]}
      />
    ),
    run: async (user) => {
      await user.click(screen.getByRole('button', { name: 'Revoke' }));
      await user.type(screen.getByRole('textbox'), 'Charges a training fee');
      await user.click(screen.getByRole('button', { name: 'Revoke' }));
    },
  },
  {
    name: 'dismiss a job report',
    action: m.resolveJobReport,
    returns: true,
    ui: () => (
      <JobReportsQueue
        headingId="h"
        initial={[
          {
            id: 'r1',
            reason: 'SCAM',
            details: null,
            createdAt: UPDATED_AT,
            jobTitle: 'Easy money',
            jobSlug: 'easy',
            companyName: 'Shady',
            companyVerified: false,
          },
        ]}
      />
    ),
    run: click('Dismiss'),
  },
];

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const fn of Object.values(m)) fn.mockReset();
  useUiStore.setState({ toasts: [] });
  usePostJobDraftStore.getState().clear();
  localStorage.clear();
});

async function act(c: Case) {
  const user = userEvent.setup();
  render(
    <>
      <Toaster />
      <Boundary>{c.ui()}</Boundary>
    </>,
  );
  await c.run(user);
  await waitFor(() => expect(c.action).toHaveBeenCalled());
}

const page = () => document.body.textContent ?? '';

function expectNothingRaw() {
  for (const text of NEVER_SHOWN) expect(page()).not.toContain(text);
}

describe.each(cases)('$name', (c) => {
  it('says to try again, in plain words, when the server faults', async () => {
    c.action.mockRejectedValue(failures.fault());
    await act(c);
    await waitFor(() => expect(page()).toMatch(/try again/i));
    expect(page()).toMatch(/on our side/i);
    expectNothingRaw();
  });

  it('calls a dropped connection a connection problem', async () => {
    c.action.mockRejectedValue(failures.connection());
    await act(c);
    await waitFor(() => expect(page()).toMatch(/connection/i));
    expectNothingRaw();
  });

  it.runIf(c.returns)('shows the reason the server gave', async () => {
    c.action.mockResolvedValue({ ok: false, error: REASON });
    await act(c);
    await waitFor(() => expect(page()).toContain(REASON));
    expectNothingRaw();
  });

  it.skipIf(c.noBoundary)('lets a redirect through instead of calling it an error', async () => {
    c.action.mockRejectedValue(failures.redirect());
    await act(c);
    await screen.findByText('navigated away');
    expect(useUiStore.getState().toasts.filter((t) => t.tone === 'error')).toEqual([]);
    expectNothingRaw();
  });
});
