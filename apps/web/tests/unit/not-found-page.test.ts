import { describe, it, expect } from 'vitest';
import { metadata } from '@/app/not-found';

// Without a title of its own the 404 inherits the root default, "Joblify — Find
// your next role", so the tab, the history entry and a screen reader's page
// announcement all say the visitor reached the home page.
describe('the global 404 page', () => {
  it('is titled as a missing page (the layout appends " · Joblify")', () => {
    expect(metadata.title).toBe('Page not found');
  });
});
