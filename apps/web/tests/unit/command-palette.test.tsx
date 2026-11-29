// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { UserType } from '@prisma/client';
import { AuthHint } from '@/app/components/auth-hint';
import { CommandPalette } from '@/app/components/command-palette';
import { useAuthHint } from '@/lib/stores/auth-hint';
import { useUiStore } from '@/lib/stores/ui';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

// The palette's results are a listbox driven from the search field with
// aria-activedescendant. Its rows were <li>s inside role="listbox", which a
// screen reader reads as list items outside any list (axe: one violation per
// row), and it offered every role's pages, so "Post a job" took a jobseeker to
// employer setup.

function openPaletteAs(role: UserType | null) {
  render(<AuthHint userId={role ? 'user_1' : null} role={role} />);
  useUiStore.setState({ isCommandPaletteOpen: true });
  render(<CommandPalette />);
}

const optionLabels = () => screen.getAllByRole('option').map((o) => o.textContent);

beforeEach(() => {
  localStorage.clear();
  useAuthHint.setState({ userId: undefined, role: undefined });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  useUiStore.setState({ isCommandPaletteOpen: false });
});

describe('CommandPalette', () => {
  it('has no axe violations', async () => {
    openPaletteAs('JOB_SEEKER');
    const { violations } = await axe.run(screen.getByRole('dialog'));
    expect(violations.map((v) => `${v.id}: ${v.nodes.length} node(s)`)).toEqual([]);
  });

  it('names each section group after its heading', () => {
    openPaletteAs('COMPANY');
    const groups = screen.getAllByRole('group').map((g) => g.getAttribute('aria-labelledby'));
    const names = groups.map((id) => document.getElementById(id!)?.textContent);
    expect(names).toEqual(['Go to', 'Company', 'Theme', 'Help']);
  });

  it('offers a jobseeker the jobseeker pages and none of the company ones', () => {
    openPaletteAs('JOB_SEEKER');
    expect(optionLabels()).toContain('My applications');
    expect(optionLabels()).not.toContain('Post a job');
    expect(optionLabels()).not.toContain('Company settings');
  });

  it('offers a company the company pages and none of the jobseeker ones', () => {
    openPaletteAs('COMPANY');
    expect(optionLabels()).toContain('Post a job');
    expect(optionLabels()).not.toContain('My applications');
  });

  it('offers a signed-out visitor neither role’s pages', () => {
    openPaletteAs(null);
    expect(optionLabels()).toContain('Find jobs');
    expect(optionLabels()).not.toContain('My applications');
    expect(optionLabels()).not.toContain('Post a job');
  });

  it('moves the highlight across section groups with the arrow keys', async () => {
    openPaletteAs('JOB_SEEKER');
    const field = screen.getByRole('combobox');
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    const active = document.getElementById(field.getAttribute('aria-activedescendant')!);
    expect(active?.getAttribute('role')).toBe('option');
    expect(active?.getAttribute('aria-selected')).toBe('true');
    expect(active?.textContent).toBe('My applications');
  });
});
