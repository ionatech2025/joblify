// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthHint } from '@/app/components/auth-hint';
import { ResumeBuilderForm } from '@/app/(authenticated)/jobseeker/resumes/builder/builder-form';
import { EditJobForm } from '@/app/company/jobs/[id]/edit/edit-job-form';
import type { PostJobFormValues } from '@/app/company/jobs/job-form-schema';
import { DRAFT_OWNER_KEY, wipeDrafts } from '@/lib/stores/clear-drafts';
import { useAuthHint } from '@/lib/stores/auth-hint';

const m = vi.hoisted(() => ({
  saveWorkExperiences: vi.fn(),
  updateJob: vi.fn(),
}));
vi.mock('@/app/actions/work-experience', () => ({ saveWorkExperiences: m.saveWorkExperiences }));
vi.mock('@/app/actions/generate-resume', () => ({ generateResume: vi.fn() }));
vi.mock('@/app/actions/post-job', () => ({ updateJob: m.updateJob, archiveJob: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

// The résumé builder's work history and a job's edit form are the two long
// forms that kept nothing: leaving the page, or a lapsed session sending the
// save to /sign-in, threw the typing away. They now keep a draft the way the
// profile does: for the person who typed it, until it is saved, and never over
// a newer save.

const savedHistory = [
  {
    company: 'Byte Foundry',
    title: 'Engineer',
    startDate: '2021',
    endDate: 'Present',
    description: '',
  },
];
const savedJob: PostJobFormValues = {
  title: 'Backend Engineer',
  description: 'Build and run the payments API. '.repeat(3),
  requirements: 'Go',
  industry: 'TECHNOLOGY',
  jobType: 'FULL_TIME',
  experienceLevel: 'MID',
  workMode: 'REMOTE',
  location: 'Kampala',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: 'USD',
  salaryPeriod: 'YEAR',
  locationCountry: 'UG',
  applicationDeadline: '',
  publish: true,
  closed: false,
  createChatArea: false,
};

const textbox = (name: string) => screen.getAllByRole('textbox', { name })[0] as HTMLInputElement;
const debounceWindow = () => new Promise((r) => setTimeout(r, 500));

function signedInAs(userId: string) {
  render(<AuthHint userId={userId} />);
}

function openBuilder(initialEntries = savedHistory) {
  signedInAs('alice');
  render(<ResumeBuilderForm initialEntries={initialEntries} />);
}

function openJob(jobId: string, initial: PostJobFormValues = savedJob) {
  signedInAs('alice');
  render(<EditJobForm jobId={jobId} initial={initial} status="PUBLISHED" />);
}

/** Navigating away unmounts the form; the draft must already be in storage. */
function leave() {
  cleanup();
}

beforeEach(() => {
  wipeDrafts();
  localStorage.setItem(DRAFT_OWNER_KEY, 'alice');
  useAuthHint.setState({ userId: undefined });
  m.saveWorkExperiences.mockResolvedValue(undefined);
  m.updateJob.mockResolvedValue({ ok: true, data: undefined });
});

afterEach(cleanup);

describe('résumé builder work history', () => {
  it('is kept in the browser when the person leaves, and comes back as unsaved work', async () => {
    openBuilder();
    await userEvent.type(textbox('Description'), 'Led the payments team');
    leave();
    expect(JSON.stringify(localStorage)).toContain('Led the payments team');

    openBuilder();
    expect(textbox('Description').value).toBe('Led the payments team');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: /generate resume pdf/i }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('is not given to the next person who signs in on the same browser', async () => {
    openBuilder();
    await userEvent.type(textbox('Description'), 'Led the payments team');
    leave();

    signedInAs('bob');
    render(<ResumeBuilderForm initialEntries={savedHistory} />);
    expect(textbox('Description').value).toBe('');
    expect(JSON.stringify(localStorage)).not.toContain('Led the payments team');
  });

  it('is dropped when the work history has been saved again since (another device)', async () => {
    openBuilder();
    await userEvent.type(textbox('Description'), 'Typed on the phone');
    leave();

    openBuilder([{ ...savedHistory[0]!, description: 'Saved on the laptop' }]);
    expect(textbox('Description').value).toBe('Saved on the laptop');
  });

  it('leaves no copy in the browser once saved', async () => {
    openBuilder();
    await userEvent.type(textbox('Description'), 'Led the payments team');
    await userEvent.click(screen.getByRole('button', { name: /save work experience/i }));
    await waitFor(() => expect(m.saveWorkExperiences).toHaveBeenCalled());
    await debounceWindow();
    expect(JSON.stringify(localStorage)).not.toContain('Led the payments team');
  });
});

describe('job edit form', () => {
  it('keeps unsaved edits through leaving the page, as unsaved work', async () => {
    openJob('job_1');
    await userEvent.type(textbox('Title'), ' (Payments)');
    leave();
    expect(JSON.stringify(localStorage)).toContain('Backend Engineer (Payments)');

    openJob('job_1');
    expect(textbox('Title').value).toBe('Backend Engineer (Payments)');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
  });

  it('keeps each job’s draft to that job, through a visit to another', async () => {
    openJob('job_1');
    await userEvent.type(textbox('Title'), ' (Payments)');
    leave();

    openJob('job_2', { ...savedJob, title: 'Data Analyst' });
    expect(textbox('Title').value).toBe('Data Analyst');
    leave();

    openJob('job_1');
    expect(textbox('Title').value).toBe('Backend Engineer (Payments)');
  });

  it('is dropped when the job has been saved again since', async () => {
    openJob('job_1');
    await userEvent.type(textbox('Title'), ' (Payments)');
    leave();

    openJob('job_1', { ...savedJob, title: 'Senior Backend Engineer' });
    expect(textbox('Title').value).toBe('Senior Backend Engineer');
  });

  it('leaves no copy in the browser once saved', async () => {
    openJob('job_1');
    await userEvent.type(textbox('Title'), ' (Payments)');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(m.updateJob).toHaveBeenCalled());
    await debounceWindow();
    expect(JSON.stringify(localStorage)).not.toContain('(Payments)');
  });
});
