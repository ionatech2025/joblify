// @vitest-environment jsdom

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import type { ApplicationStatus } from '@prisma/client';

const m = vi.hoisted(() => ({ updateStatus: vi.fn(), saveNote: vi.fn(), openChat: vi.fn() }));
vi.mock('@/app/actions/chat', () => ({ openChatThread: m.openChat }));
vi.mock('@/app/actions/update-applicant-status', () => ({
  updateApplicantStatus: m.updateStatus,
  saveApplicantNote: m.saveNote,
}));

import { ApplicantsBoard } from '@/app/company/applicants/[jobId]/applicants-board';

function row(id: string, firstName: string, status: ApplicationStatus = 'SUBMITTED') {
  return {
    id,
    status,
    appliedAt: '2026-11-01T00:00:00.000Z',
    matchScore: null,
    coverLetter: null,
    recruiterNotes: null as string | null,
    resumeUrl: `/api/v1/resumes/${id}/file`,
    seeker: { id: `s-${id}`, firstName, lastName: null, email: `${id}@x.test`, headline: null },
  };
}

const column = (name: string) => screen.getByRole('region', { name: new RegExp(`^${name},`) });
const stageControl = (id: string) => document.querySelector(`[data-stage-control="${id}"]`);

beforeEach(() => {
  m.updateStatus.mockResolvedValue({ ok: true, data: undefined });
  m.saveNote.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ApplicantsBoard', () => {
  it('offers Message only on cards in a chat stage of a job with chat on', async () => {
    m.openChat.mockResolvedValue({ ok: true, data: undefined });
    const applications = [
      row('a', 'Ada', 'SHORTLISTED'),
      row('b', 'Bo', 'VIEWED'),
      row('c', 'Cy', 'REJECTED'),
    ];
    const { rerender } = render(
      <ApplicantsBoard applications={applications} showClosed chatAreaId="area1" />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Message Ada' }));
    expect(m.openChat.mock.calls).toEqual([['area1', 's-a']]);

    rerender(<ApplicantsBoard applications={applications} showClosed />);
    expect(screen.queryByRole('button', { name: /^Message/ })).toBeNull();
    rerender(
      <ApplicantsBoard applications={applications} showClosed readOnly chatAreaId="area1" />,
    );
    expect(screen.queryByRole('button', { name: /^Message/ })).toBeNull();
  });

  it('tells the recruiter the candidate can get these notes, instead of calling them private', () => {
    render(<ApplicantsBoard applications={[row('a', 'Ada')]} showClosed={false} />);
    const notes = screen.getByRole('textbox', {
      name: 'Notes for Ada',
      description: /candidate can get a copy of these notes/i,
    });
    expect(notes.getAttribute('placeholder') ?? '').not.toMatch(/private/i);
  });

  it('keeps a just-saved note when the card moves to another column', async () => {
    const user = userEvent.setup();
    let settle!: () => void;
    const inFlight = new Promise<void>((resolve) => (settle = resolve));
    m.saveNote.mockReturnValue(inFlight);
    m.updateStatus.mockReturnValue(inFlight.then(() => ({ ok: true, data: undefined })));
    render(<ApplicantsBoard applications={[row('a', 'Ada'), row('b', 'Bo')]} showClosed={false} />);

    await user.type(screen.getByRole('textbox', { name: 'Notes for Ada' }), 'Strong Go background');
    await user.click(screen.getByRole('button', { name: 'Advance Ada to Viewed' }));

    expect(m.saveNote).toHaveBeenCalledWith('a', 'Strong Go background');
    const moved = within(column('Viewed')).getByRole('textbox', { name: 'Notes for Ada' });
    expect((moved as HTMLTextAreaElement).value).toBe('Strong Go background');
    // React entangles every pending transition; leaving these open would hold
    // the next test's transitions open too.
    await act(async () => settle());
  });

  const withNote = (notes: string) => ({ ...row('a', 'Ada'), recruiterNotes: notes });
  const notesFor = (name: string) =>
    screen.getByRole('textbox', { name: `Notes for ${name}` }) as HTMLTextAreaElement;

  it('shows a read-only board with no stage controls and notes nobody can edit', () => {
    render(
      <ApplicantsBoard
        applications={[withNote('Call back'), row('b', 'Bo', 'SHORTLISTED')]}
        showClosed={false}
        readOnly
      />,
    );
    expect(within(column('Shortlisted')).getByText('Bo')).toBeTruthy();
    expect(stageControl('a')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Advance|Move) / })).toBeNull();
    expect(notesFor('Ada').readOnly).toBe(true);
    expect(notesFor('Ada').value).toBe('Call back');
  });

  it('says closed applicants are hidden, rather than "no applicants yet", when only they exist', () => {
    render(<ApplicantsBoard applications={[]} showClosed={false} hiddenClosed={3} />);
    expect(screen.getByText('No open applicants')).toBeTruthy();
    expect(screen.getByText(/3 closed applicants are hidden/)).toBeTruthy();
    expect(screen.queryByText('No applicants yet')).toBeNull();
  });

  it('shows a note saved elsewhere and never saves the stale one over it', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ApplicantsBoard applications={[withNote('X'), row('b', 'Bo')]} showClosed={false} />,
    );
    rerender(<ApplicantsBoard applications={[withNote('Y'), row('b', 'Bo')]} showClosed={false} />);

    notesFor('Ada').focus();
    await user.tab();

    expect(notesFor('Ada').value).toBe('Y');
    expect(m.saveNote).not.toHaveBeenCalled();
  });

  it('keeps an unsaved draft when a newer note arrives, and saves the draft once', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ApplicantsBoard applications={[withNote('X'), row('b', 'Bo')]} showClosed={false} />,
    );
    await user.type(notesFor('Ada'), ' and Y');
    rerender(<ApplicantsBoard applications={[withNote('Y'), row('b', 'Bo')]} showClosed={false} />);
    expect(notesFor('Ada').value).toBe('X and Y');

    await user.tab();
    notesFor('Ada').focus();
    await user.tab();

    expect(m.saveNote.mock.calls).toEqual([['a', 'X and Y']]);
  });

  it('keeps the draft after a failed save so leaving the field again retries it', async () => {
    const user = userEvent.setup();
    m.saveNote.mockRejectedValueOnce(new Error('Network down'));
    render(<ApplicantsBoard applications={[withNote('X'), row('b', 'Bo')]} showClosed={false} />);

    await user.type(notesFor('Ada'), ' and Y');
    await user.tab();
    await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull());
    expect(notesFor('Ada').value).toBe('X and Y');

    notesFor('Ada').focus();
    await user.tab();
    expect(m.saveNote.mock.calls).toEqual([
      ['a', 'X and Y'],
      ['a', 'X and Y'],
    ]);
  });

  it('shows the server rows it is handed, without a reload', () => {
    const { rerender } = render(
      <ApplicantsBoard applications={[row('a', 'Ada')]} showClosed={false} />,
    );
    const saved = { ...row('a', 'Ada', 'SHORTLISTED'), recruiterNotes: 'Call Tuesday' };
    rerender(<ApplicantsBoard applications={[row('c', 'Cy'), saved]} showClosed={false} />);

    expect(within(column('New')).getByText('Cy')).toBeTruthy();
    const ada = within(column('Shortlisted')).getByRole('textbox', { name: 'Notes for Ada' });
    expect((ada as HTMLTextAreaElement).value).toBe('Call Tuesday');
  });

  // Next answers a revalidating action with the refreshed page in the same
  // response, so the new props and the action's result commit together.
  function serverAction(rerender: (ui: ReactElement) => void) {
    let finish!: (rows: ReturnType<typeof row>[]) => Promise<void>;
    m.updateStatus.mockReturnValue(
      new Promise((resolve) => {
        finish = (rows) =>
          act(async () => {
            rerender(<ApplicantsBoard applications={rows} showClosed={false} />);
            resolve({ ok: true, data: undefined });
          });
      }),
    );
    return (rows: ReturnType<typeof row>[]) => finish(rows);
  }

  it("puts focus on the moved card's stage control, and keeps it there", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ApplicantsBoard applications={[row('a', 'Ada'), row('b', 'Bo')]} showClosed={false} />,
    );
    const respond = serverAction(rerender);

    await user.click(screen.getByRole('button', { name: 'Advance Ada to Viewed' }));
    // The stage on screen goes with the move, so a stale board is refused.
    expect(m.updateStatus).toHaveBeenCalledWith('a', 'VIEWED', 'SUBMITTED');
    expect(within(column('Viewed')).getByText('Ada')).toBeTruthy();
    expect(document.activeElement).toBe(stageControl('a'));

    await respond([row('a', 'Ada', 'VIEWED'), row('b', 'Bo')]);
    expect(within(column('Viewed')).getByText('Ada')).toBeTruthy();
    expect(document.activeElement).toBe(stageControl('a'));
  });

  it('moves focus to the next card when a rejected card leaves the board', async () => {
    const user = userEvent.setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { rerender } = render(
      <ApplicantsBoard applications={[row('a', 'Ada'), row('b', 'Bo')]} showClosed={false} />,
    );
    const respond = serverAction(rerender);

    (stageControl('a') as HTMLElement).focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitem', { name: 'Rejected' }));

    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/move them back later/));
    expect(m.updateStatus).toHaveBeenCalledWith('a', 'REJECTED', 'SUBMITTED');
    expect(screen.queryByText('Ada')).toBeNull();
    expect(document.activeElement).toBe(stageControl('b'));

    await respond([row('a', 'Ada', 'REJECTED'), row('b', 'Bo')]);
    expect(screen.queryByText('Ada')).toBeNull();
    expect(document.activeElement).toBe(stageControl('b'));
  });

  it('asks before an offer, says the candidate will be emailed, and moves nothing on cancel', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(
      <ApplicantsBoard
        applications={[row('a', 'Ada', 'INTERVIEW_SCHEDULED')]}
        showClosed={false}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Advance Ada to Offer extended' }));

    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Ada.*emailed/));
    expect(m.updateStatus).not.toHaveBeenCalled();
    expect(within(column('Interview')).getByText('Ada')).toBeTruthy();
  });

  it('asks before marking a candidate hired, and moves them once confirmed', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(
      <ApplicantsBoard applications={[row('a', 'Ada', 'OFFER_EXTENDED')]} showClosed={false} />,
    );

    (stageControl('a') as HTMLElement).focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitem', { name: 'Hired' }));

    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Ada.*emailed/));
    expect(m.updateStatus).toHaveBeenCalledWith('a', 'HIRED', 'OFFER_EXTENDED');
  });

  it('returns a refused move, and focus, to the original column', async () => {
    const user = userEvent.setup();
    m.updateStatus.mockResolvedValue({ ok: false, error: 'The candidate withdrew.' });
    render(<ApplicantsBoard applications={[row('a', 'Ada'), row('b', 'Bo')]} showClosed={false} />);

    await user.click(screen.getByRole('button', { name: 'Advance Ada to Viewed' }));

    await waitFor(() => expect(within(column('New')).getByText('Ada')).toBeTruthy());
    expect(document.activeElement).toBe(stageControl('a'));
  });
});
