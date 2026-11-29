'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Bell,
  Bookmark,
  Briefcase,
  Building2,
  FileText,
  Gauge,
  Info,
  MessageSquare,
  Monitor,
  Moon,
  Search,
  SendHorizontal,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  UserRound,
  Users,
} from 'lucide-react';
import { useAuthHint } from '@/lib/stores/auth-hint';
import { useUiStore } from '@/lib/stores/ui';
import { commandsFor, filterCommands, groupBySection, type Command } from '@/lib/ui/commands';
import { applyTheme } from '@/lib/ui/theme';
import { EmptyState } from './ui/empty-state';
import { Kbd, KbdHint } from './ui/kbd';

// The catalogue in lib/ui/commands.ts names its icons as strings so it stays
// free of UI imports; this is where those names become components.
const ICONS: Record<string, typeof Search> = {
  Bell,
  Bookmark,
  Briefcase,
  Building2,
  FileText,
  Gauge,
  Info,
  MessageSquare,
  Monitor,
  Moon,
  Search,
  SendHorizontal,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  UserRound,
  Users,
};

export function CommandPalette() {
  const open = useUiStore((s) => s.isCommandPaletteOpen);
  const setOpen = useUiStore((s) => s.setCommandPaletteOpen);

  // Global shortcut, bound once at the document so it works from any page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen(!useUiStore.getState().isCommandPaletteOpen);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [setOpen]);

  // The dialog owns query/highlight state and only exists while open, so every
  // open starts clean without an effect resetting state on the `open` edge.
  return open ? <PaletteDialog /> : null;
}

function PaletteDialog() {
  const router = useRouter();
  const setOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const setTheme = useUiStore((s) => s.setTheme);

  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusTo = useRef<Element | null>(null);
  const baseId = useId();

  const role = useAuthHint((s) => s.role);
  const results = useMemo(() => filterCommands(commandsFor(role), query), [role, query]);
  const groups = useMemo(() => groupBySection(results), [results]);

  useEffect(() => {
    restoreFocusTo.current = document.activeElement;
    inputRef.current?.focus();
    // Stop the page behind the dialog from scrolling.
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
      (restoreFocusTo.current as HTMLElement | null)?.focus?.();
    };
  }, []);

  // Keep the highlighted row in view during keyboard traversal.
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const run = useCallback(
    (command: Command) => {
      setOpen(false);
      if (command.theme) {
        setTheme(command.theme);
        applyTheme(command.theme);
        return;
      }
      if (command.href) router.push(command.href);
    },
    [router, setOpen, setTheme],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Focus containment. aria-modal="true" tells assistive tech the rest of the
    // page isn't there — but it does nothing to Tab, so without this a keyboard
    // user tabbed straight out of the dialog into content their screen reader
    // insists does not exist. Everything else about this dialog was already
    // right (focus restore, scroll lock, Escape, the combobox pattern); this
    // was the one missing piece.
    if (e.key === 'Tab') {
      const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusables || focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (results.length ? (i + 1) % results.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (results.length ? (i - 1 + results.length) % results.length : 0));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(Math.max(0, results.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const command = results[active];
      if (command) run(command);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center p-4 pt-[10vh]"
      role="presentation"
      onKeyDown={onKeyDown}
    >
      {/* Backdrop. Escape (handled above) is the keyboard equivalent of clicking
          it, and it is inert to AT via aria-hidden. */}
      <div aria-hidden className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="border-border bg-surface shadow-raised rounded-card relative flex w-full max-w-xl flex-col overflow-hidden border"
      >
        <div className="border-border flex items-center gap-2.5 border-b px-4">
          <Search aria-hidden className="text-fg-subtle size-4 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            placeholder="Search pages and actions…"
            aria-label="Search pages and actions"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls={results.length > 0 ? `${baseId}-list` : undefined}
            aria-activedescendant={results[active] ? `${baseId}-${results[active].id}` : undefined}
            autoComplete="off"
            className="text-fg placeholder:text-fg-subtle w-full bg-transparent py-3.5 text-sm outline-none max-sm:text-base pointer-coarse:text-base"
          />
          <Kbd className="hidden sm:inline-flex">esc</Kbd>
        </div>

        {results.length === 0 ? (
          <div className="p-2">
            <EmptyState
              size="sm"
              icon={<Search />}
              title="No results found"
              description={`Nothing matches “${query.trim()}”. Try a shorter search.`}
              className="border-0 bg-transparent"
            />
          </div>
        ) : (
          // The listbox is the scroller itself: as the combobox's popup it is
          // exempt from needing a tab stop, which a wrapper div was not.
          <div
            ref={listRef}
            id={`${baseId}-list`}
            role="listbox"
            aria-label="Results"
            className="max-h-[min(24rem,50vh)] overflow-y-auto p-2"
          >
            {groups.map(({ section, rows }, g) => (
              <div key={section} role="group" aria-labelledby={`${baseId}-group-${g}`}>
                <div id={`${baseId}-group-${g}`} className="caption px-2 pt-3 pb-1.5">
                  {section}
                </div>
                {rows.map(({ command, index }) => {
                  const Icon = ICONS[command.icon] ?? Search;
                  return (
                    <div
                      key={command.id}
                      id={`${baseId}-${command.id}`}
                      data-index={index}
                      role="option"
                      aria-selected={index === active}
                      onClick={() => run(command)}
                      onMouseMove={() => setActive(index)}
                      className={`flex cursor-pointer items-center gap-3 rounded-[0.625rem] px-2.5 py-2 text-sm ${
                        index === active ? 'bg-surface-sunken text-fg' : 'text-fg-muted'
                      }`}
                    >
                      <Icon aria-hidden className="size-4 shrink-0" />
                      <span className="truncate">{command.label}</span>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}

        <div className="border-border bg-surface-sunken flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t px-4 py-2.5">
          <KbdHint keys={['↑', '↓']}>navigate</KbdHint>
          <KbdHint keys={['↵']}>open</KbdHint>
          <KbdHint keys={['esc']}>close</KbdHint>
        </div>
      </div>
    </div>
  );
}
