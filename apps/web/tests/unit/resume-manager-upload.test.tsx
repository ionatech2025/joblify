// @vitest-environment jsdom

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as Navigation from 'next/navigation';

const m = vi.hoisted(() => ({
  upload: vi.fn(),
  registerResume: vi.fn(),
  uploadResumeDirect: vi.fn(),
}));

vi.mock('@vercel/blob/client', () => ({ upload: m.upload }));
vi.mock('@/app/actions/uploads', () => ({
  registerResume: m.registerResume,
  uploadResumeDirect: m.uploadResumeDirect,
  deleteResume: vi.fn(),
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof Navigation>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

import { ResumeManager } from '@/app/(authenticated)/jobseeker/resumes/resume-manager';

const REGISTERED = { id: 'r1', title: 'cv.pdf', createdAt: '2026-11-29T00:00:00.000Z' };

function pick(): void {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(['%PDF-1.4'], 'cv.pdf', { type: 'application/pdf' });
  fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.upload.mockResolvedValue({
    url: 'https://s.private.blob.vercel-storage.com/resumes/u1/cv.pdf',
  });
  m.uploadResumeDirect.mockResolvedValue({ ok: true, data: REGISTERED });
});

afterEach(cleanup);

describe('ResumeManager upload', () => {
  it('does not upload a second copy when the stored file cannot be registered', async () => {
    m.registerResume.mockResolvedValue({
      ok: false,
      error: 'You can keep up to 10 résumés. Delete one to upload another.',
    });
    render(<ResumeManager userId="u1" initialResumes={[]} returnTo={null} />);
    pick();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'You can keep up to 10 résumés',
    );
    expect(m.uploadResumeDirect).not.toHaveBeenCalled();
  });

  it('does not upload a second copy when registering throws', async () => {
    m.registerResume.mockRejectedValue(new Error('db down'));
    render(<ResumeManager userId="u1" initialResumes={[]} returnTo={null} />);
    pick();
    await screen.findByRole('alert');
    expect(m.uploadResumeDirect).not.toHaveBeenCalled();
  });

  it('falls back to the direct upload only when the browser upload itself fails', async () => {
    m.upload.mockRejectedValue(new Error('Vercel Blob: no token'));
    render(<ResumeManager userId="u1" initialResumes={[]} returnTo={null} />);
    pick();
    await waitFor(() => expect(m.uploadResumeDirect).toHaveBeenCalledTimes(1));
    expect(m.registerResume).not.toHaveBeenCalled();
  });
});
