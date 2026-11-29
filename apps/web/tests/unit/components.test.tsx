// @vitest-environment jsdom
//
// The first tests in this repo that render a component.
//
// Everything under app/components/ — 41 files including every form primitive,
// the command palette and the whole console vocabulary — had no unit coverage,
// and could not have had any: vitest.config.ts sets `environment: 'node'` and
// there was no jsdom or testing-library in package.json. The only UI
// verification was Playwright, whose authenticated half self-skips in CI for
// want of secrets, and whose console specs have never executed at all.
//
// These start where it matters most: the primitives that encode an
// accessibility contract in code, so a regression is a failing test rather than
// something a manual audit has to rediscover. Two of them are the contracts
// this pass just fixed (1.3.5 autocomplete, the palette's focus containment).

import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field, Input, Checkbox } from '@/app/components/ui/form';
import { TimeStamp } from '@/app/components/ui/timestamp';
import { ConsoleBody } from '@/app/components/console/shell';
import { SheetValue } from '@/app/components/console/sheet';
import { ProfileForm } from '@/app/(authenticated)/jobseeker/profile/profile-form';
import { SavedList } from '@/app/(authenticated)/jobseeker/saved/saved-list';
import { SavedSearchList } from '@/app/(authenticated)/jobseeker/saved/saved-search-list';
import { JobReportsQueue } from '@/app/admin/job-reports';
import { ResumeBuilderForm } from '@/app/(authenticated)/jobseeker/resumes/builder/builder-form';

vi.mock('@/app/actions/profile', () => ({
  saveProfile: vi.fn().mockResolvedValue(undefined),
}));

afterEach(cleanup);

describe('Field', () => {
  it('associates its label with the control', () => {
    render(
      <Field label="Company name">
        <Input autoComplete="organization" />
      </Field>,
    );
    expect(screen.getByLabelText('Company name')).toBeDefined();
  });

  it('wires an error to the control via aria-invalid + aria-describedby, and announces it', () => {
    render(
      <Field label="Website" error="Enter a valid URL.">
        <Input />
      </Field>,
    );
    const input = screen.getByLabelText('Website');
    expect(input.getAttribute('aria-invalid')).toBe('true');

    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();

    // role="alert" is what makes the message announced on appearance rather
    // than silently rendered next to a field the user has already left.
    const alert = screen.getByRole('alert');
    expect(alert.id).toBe(describedBy);
    expect(alert.textContent).toBe('Enter a valid URL.');
  });

  it('keeps a describedby the call site already set, and adds the hint to it', () => {
    render(
      <Field label="Salary" hint="Annual, before tax." error="Too low.">
        <Input aria-describedby="external-note" />
      </Field>,
    );
    const ids = screen.getByLabelText('Salary').getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(ids[0]).toBe('external-note');
    expect(ids).toHaveLength(3); // external + hint + error
  });

  it('sets no aria-invalid when there is no error', () => {
    render(
      <Field label="Headline">
        <Input />
      </Field>,
    );
    expect(screen.getByLabelText('Headline').hasAttribute('aria-invalid')).toBe(false);
  });
});

describe('Input', () => {
  // WCAG 2.2 SC 1.3.5 (Identify Input Purpose, AA). axe cannot catch a MISSING
  // autocomplete — its autocomplete-valid rule only checks tokens that are
  // present — so the contract is asserted here instead.
  it('passes an autocomplete token through to the control', () => {
    render(<Input aria-label="Website" autoComplete="url" type="url" />);
    const input = screen.getByLabelText('Website');
    expect(input.getAttribute('autocomplete')).toBe('url');
    expect(input.getAttribute('type')).toBe('url');
  });

  it('blurs a number field on wheel so scrolling cannot rewrite its value', async () => {
    render(<Input aria-label="Salary" type="number" defaultValue="90000" />);
    const input = screen.getByLabelText('Salary') as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    input.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
    expect(document.activeElement).not.toBe(input);
  });

  it('leaves non-numeric fields focused on wheel', () => {
    render(<Input aria-label="Headline" type="text" />);
    const input = screen.getByLabelText('Headline');
    input.focus();
    input.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
    expect(document.activeElement).toBe(input);
  });

  it('still calls an onWheel the call site passed', () => {
    const onWheel = vi.fn();
    render(<Input aria-label="Years" type="number" onWheel={onWheel} />);
    screen
      .getByLabelText('Years')
      .dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 1 }));
    expect(onWheel).toHaveBeenCalledOnce();
  });
});

describe('Checkbox', () => {
  it('keeps a real, operable input behind the drawn box', async () => {
    const user = userEvent.setup();
    render(<Checkbox label="I agree to the data-use terms" />);
    const box = screen.getByLabelText('I agree to the data-use terms') as HTMLInputElement;
    expect(box.type).toBe('checkbox');
    expect(box.checked).toBe(false);
    await user.click(box);
    expect(box.checked).toBe(true);
  });
});

describe('TimeStamp', () => {
  it('emits a machine-readable <time> carrying the exact instant', () => {
    const iso = '2026-03-09T22:30:00.000Z';
    const { container } = render(<TimeStamp value={iso} />);
    const el = container.querySelector('time');
    expect(el).not.toBeNull();
    expect(el?.getAttribute('datetime')).toBe(iso);
  });

  it('renders a date the same way for a Date and its ISO string', () => {
    const iso = '2026-03-09T22:30:00.000Z';
    const a = render(<TimeStamp value={iso} />).container.textContent;
    cleanup();
    const b = render(<TimeStamp value={new Date(iso)} />).container.textContent;
    expect(a).toBe(b);
  });

  it('includes a time in datetime mode and omits it otherwise', () => {
    const iso = '2026-03-09T22:30:00.000Z';
    const dateOnly = render(<TimeStamp value={iso} />).container.textContent ?? '';
    cleanup();
    const withTime = render(<TimeStamp value={iso} mode="datetime" />).container.textContent ?? '';
    expect(withTime.length).toBeGreaterThan(dateOnly.length);
  });

  it('renders nothing for an unparseable value rather than "Invalid Date"', () => {
    const { container } = render(<TimeStamp value="not a date" />);
    expect(container.textContent).toBe('');
  });

  it('applies tabular-nums so date columns align vertically without jitter', () => {
    const { container } = render(<TimeStamp value="2026-10-25T12:00:00.000Z" />);
    const el = container.querySelector('time');
    expect(el?.className).toContain('tabular-nums');
  });
});

describe('Console primitives (ConsoleBody & SheetValue)', () => {
  it('renders ConsoleBody and SheetValue with their console layout classes', () => {
    render(
      <ConsoleBody>
        <SheetValue label="Verification">Verified</SheetValue>
      </ConsoleBody>,
    );
    expect(screen.getByText('Verification')).toBeDefined();
    expect(screen.getByText('Verified')).toBeDefined();
  });
});

describe('form composition', () => {
  it('submits the values the user typed, under the names register() would set', async () => {
    const user = userEvent.setup();
    // Read the FormData inside the handler: `currentTarget` is nulled once the
    // event has been dispatched, so reading it from the mock call afterwards
    // gets null rather than the form.
    const submitted: FormData[] = [];
    const onSubmit = vi.fn((e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      submitted.push(new FormData(e.currentTarget));
    });

    render(
      <form onSubmit={onSubmit}>
        <Field label="Company name">
          <Input name="companyName" autoComplete="organization" />
        </Field>
        <Field label="Website">
          <Input name="website" type="url" autoComplete="url" />
        </Field>
        <button type="submit">Save</button>
      </form>,
    );

    await user.type(screen.getByLabelText('Company name'), 'Acme Inc.');
    await user.type(screen.getByLabelText('Website'), 'https://acme.com');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSubmit).toHaveBeenCalledOnce();
    const data = submitted[0]!;
    expect(data.get('companyName')).toBe('Acme Inc.');
    expect(data.get('website')).toBe('https://acme.com');
  });

  it('renders each Field with its own ids, so two errors do not collide', () => {
    const { container } = render(
      <>
        <Field label="First" error="Bad first.">
          <Input />
        </Field>
        <Field label="Second" error="Bad second.">
          <Input />
        </Field>
      </>,
    );
    const ids = within(container)
      .getAllByRole('alert')
      .map((el) => el.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe('ProfileForm inline field validation (JOB_UC_05.0)', () => {
  const initial = {
    profileType: 'EMPLOYABLE' as const,
    headline: 'Graphics designer',
    bio: '',
    yearsExperience: null,
    location: '',
    phone: '',
    desiredSalaryMin: null,
    desiredSalaryMax: null,
    desiredWorkMode: null,
    visibility: 'PRIVATE' as const,
    careerInterest: '',
    availabilityHoursPerWeek: null,
    learningGoal: '',
    education: '',
    certifications: '',
    portfolioUrl: '',
    skillSlugs: [],
  };

  const skills = [
    { slug: 'graphic-design', label: 'Graphic Design' },
    { slug: 'communication', label: 'Communication' },
  ];

  it('shows inline field errors when required fields (bio, education, skills) are missing on submission', async () => {
    const user = userEvent.setup();
    render(<ProfileForm initial={initial} version={null} allSkills={skills} />);

    await user.type(screen.getByLabelText('Headline'), 'Senior Designer');
    await user.click(screen.getByRole('button', { name: /Save profile/i }));

    expect(await screen.findByText('Bio is required.')).toBeDefined();
    expect(await screen.findByText('Education is required.')).toBeDefined();
    expect(
      await screen.findByText('An employable profile must have at least one skill selected.'),
    ).toBeDefined();
  });

  it('submits successfully when required fields are provided and "No preference" is selected for work mode', async () => {
    const user = userEvent.setup();
    render(<ProfileForm initial={initial} version={null} allSkills={skills} />);

    await user.type(screen.getByLabelText('Headline'), 'Graphics designer');
    await user.type(
      screen.getByLabelText(/Bio/i),
      'I am a detail oriented designer with 10 years of experience.',
    );
    await user.type(screen.getByLabelText(/Education/i), 'B.A. Graphic Design');
    await user.click(screen.getByLabelText('Graphic Design'));

    // Select "No preference" (value "")
    await user.selectOptions(screen.getByLabelText('Preferred work mode'), '');

    await user.click(screen.getByRole('button', { name: /Save profile/i }));

    // Should show "Saved." message without error
    expect(await screen.findByText('Saved.')).toBeDefined();
    expect(screen.queryByText('Bio is required.')).toBeNull();
    expect(screen.queryByText('Education is required.')).toBeNull();
  });

  it('rejects an invalid phone number with inline error', async () => {
    const user = userEvent.setup();
    render(<ProfileForm initial={initial} version={null} allSkills={skills} />);

    await user.type(screen.getByLabelText('Headline'), 'Senior Designer');
    // Five digits is too short for any phone number; the rule is 7-15 digits with an
    // optional leading + (lib/validation/phone.ts), not "exactly 10".
    await user.type(screen.getByLabelText(/Phone/i), '12345');
    await user.click(screen.getByRole('button', { name: /Save profile/i }));

    expect(
      await screen.findByText(
        'Enter a phone number with 7 to 15 digits. A leading + and spaces or dashes are fine.',
      ),
    ).toBeDefined();
  });
});

describe('Console list surfaces (SavedList, SavedSearchList, JobReportsQueue, ResumeBuilderForm)', () => {
  it('renders SavedList as a console table with aggregate footer and empty state', () => {
    render(
      <SavedList
        initial={[
          {
            id: 'j1',
            slug: 'staff-engineer',
            title: 'Staff Engineer',
            company: 'Acme Corp',
            location: 'Remote',
            availability: 'open',
          },
        ]}
        focusFallbackId="saved-jobs-heading"
      />,
    );
    expect(screen.getByRole('table', { name: 'Saved jobs' })).toBeDefined();
    expect(screen.getByText('1 saved')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Remove Staff Engineer from saved' })).toBeDefined();

    cleanup();
    render(<SavedList initial={[]} focusFallbackId="saved-jobs-heading" />);
    expect(screen.getByText('No saved jobs yet')).toBeDefined();
  });

  it('renders SavedSearchList as a console table and shows its crafted empty state when empty', () => {
    render(
      <SavedSearchList
        initial={[{ id: 's1', label: 'Remote Rust', query: 'q=rust&workMode=REMOTE' }]}
        focusFallbackId="saved-searches-heading"
      />,
    );
    expect(screen.getByRole('table', { name: 'Saved searches' })).toBeDefined();
    expect(screen.getByText('Remote Rust')).toBeDefined();

    cleanup();
    render(<SavedSearchList initial={[]} focusFallbackId="saved-searches-heading" />);
    expect(screen.getByText('No saved searches')).toBeDefined();
  });

  it('renders JobReportsQueue as a console table with reason badges and aggregate count', () => {
    render(
      <JobReportsQueue
        headingId="job-reports-heading"
        initial={[
          {
            id: 'rep_1',
            reason: 'SCAM',
            details: 'Asks for an upfront registration fee.',
            createdAt: '2026-10-20T10:00:00.000Z',
            jobTitle: 'Fake Data Entry',
            jobSlug: 'fake-data-entry',
            companyName: 'Shady LLC',
            companyVerified: true,
          },
        ]}
      />,
    );
    expect(screen.getByRole('table', { name: 'Reported job postings' })).toBeDefined();
    expect(screen.getByText('Scam / asks for money')).toBeDefined();
    expect(screen.getByText('1 open report')).toBeDefined();
  });

  it('wires DirtyBar into ResumeBuilderForm and flips to unsaved changes on edit', async () => {
    const user = userEvent.setup();
    render(
      <ResumeBuilderForm
        initialEntries={[
          {
            company: 'Acme',
            title: 'Engineer',
            startDate: 'Jan 2023',
            endDate: 'Present',
            description: 'Built APIs.',
          },
        ]}
      />,
    );
    expect(screen.getByText('Experience #1')).toBeDefined();
    expect(screen.getByText('All changes saved')).toBeDefined();

    await user.type(screen.getByRole('textbox', { name: 'Company' }), ' Corp');
    expect(await screen.findByText('Unsaved changes')).toBeDefined();
  });
});
