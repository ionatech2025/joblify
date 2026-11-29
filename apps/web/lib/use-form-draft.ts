'use client';

import { useCallback, useEffect, useRef } from 'react';
import type { FieldValues, UseFormReturn } from 'react-hook-form';
import { useAuthHint } from '@/lib/stores/auth-hint';
import { ownsDrafts } from '@/lib/stores/clear-drafts';
import { useHydrated } from '@/lib/use-hydrated';

/**
 * Restore-on-mount plus debounced persist for the console's long form drafts.
 *
 * The same eight lines were hand-rolled in four forms (jobseeker profile,
 * employer setup, post a job, company settings) and all four shared three
 * problems:
 *
 *   1. `useXDraftStore()` was called with no selector, so the component
 *      subscribed to the whole store and re-rendered on its own write.
 *   2. That re-render gave `draftStore` a fresh identity, and the persist
 *      effect listed it as a dependency — so react-hook-form's subscription
 *      was torn down and rebuilt on *every keystroke*. A bug, not a slow path.
 *   3. `persist` runs `JSON.stringify` over the whole draft and calls
 *      `localStorage.setItem` synchronously on the main thread, once per
 *      keystroke, which is the shape that shows up as input delay.
 *
 * This fixes all three: the store is reached through `getState()` rather than
 * a subscription, every dependency here is stable so the subscription is built
 * once, and writes are debounced. `apply-form.tsx` already had the selector
 * half right and keeps its own keyed store.
 *
 * A draft exists to survive a closed tab, not to be durable to the keystroke —
 * so a debounce costs nothing real, and the pending write is flushed on
 * unmount so navigating away still saves the last thing typed.
 */

/**
 * A `version` for a form whose saved row has no timestamp that only a save
 * moves (a job's updatedAt also moves on every page view): a short hash of the
 * saved values, so a draft is dropped exactly when they have changed.
 */
export function savedValuesVersion(values: unknown): string {
  let hash = 0x811c9dc5;
  for (const ch of JSON.stringify(values)) {
    hash = Math.imul(hash ^ ch.codePointAt(0)!, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function useOwnsDrafts(): boolean {
  const hydrated = useHydrated();
  const hintUserId = useAuthHint((s) => s.userId);
  return hydrated && ownsDrafts(hintUserId);
}

/** The flat `{ draft, update, clear }` shape all four draft stores share. */
type DraftStoreApi<T> = {
  getState: () => {
    draft: Partial<T>;
    baseVersion?: string | null;
    update: (patch: Partial<T>, baseVersion?: string | null) => void;
    clear: () => void;
  };
};

export function useFormDraft<T extends FieldValues>({
  store,
  watch,
  reset,
  initial,
  onRestore,
  version,
  delayMs = 400,
}: {
  /** The zustand store itself — a module singleton, so a stable dependency. */
  store: DraftStoreApi<T>;
  watch: UseFormReturn<T>['watch'];
  reset: UseFormReturn<T>['reset'];
  /** Server-loaded values. A saved draft wins field-by-field over these. */
  initial: T;
  /**
   * Called when a draft was actually restored. `reset()` rebases RHF's dirty
   * baseline, so a form with a dirty bar has to be told separately that the
   * values on screen are unsaved work.
   */
  onRestore?: () => void;
  /**
   * The server save `initial` came from (e.g. the row's updatedAt). Drafts are
   * stamped with it, and a draft stamped with any other value is discarded
   * rather than restored over newer saved data. Omit it for an unversioned form.
   */
  version?: string | null;
  delayMs?: number;
}): () => void {
  // Captured at mount and deliberately never refreshed: restore happens once,
  // against the values the form was constructed with. Not writing to these
  // during render is what keeps the hook compilable by React Compiler.
  const resetRef = useRef(reset);
  const initialRef = useRef(initial);
  const onRestoreRef = useRef(onRestore);
  const restoredRef = useRef(false);
  // Unlike `initial`, kept current: a save re-renders the page with the new
  // version, and typing after it must be stamped with that one.
  const versionRef = useRef(version);
  const pendingRef = useRef<{ timer?: ReturnType<typeof setTimeout>; values?: Partial<T> }>({});
  const owned = useOwnsDrafts();

  useEffect(() => {
    versionRef.current = version;
  }, [version]);

  useEffect(() => {
    if (restoredRef.current || !owned) return;
    restoredRef.current = true;
    const { draft, baseVersion, clear } = store.getState();
    if (Object.keys(draft).length === 0) return;
    if (versionRef.current !== undefined && baseVersion !== versionRef.current) {
      clear();
      return;
    }
    resetRef.current({ ...initialRef.current, ...draft });
    onRestoreRef.current?.();
  }, [store, owned]);

  useEffect(() => {
    const pending = pendingRef.current;

    const flush = () => {
      pending.timer = undefined;
      if (!pending.values) return;
      store.getState().update(pending.values, versionRef.current);
      pending.values = undefined;
    };

    const sub = watch((values) => {
      pending.values = values as Partial<T>;
      if (pending.timer) clearTimeout(pending.timer);
      pending.timer = setTimeout(flush, delayMs);
    });

    return () => {
      sub.unsubscribe();
      if (pending.timer) clearTimeout(pending.timer);
      // Don't lose the last keystrokes to an unmount mid-debounce — that is
      // exactly the accidental navigation the draft exists for.
      flush();
    };
  }, [store, watch, delayMs]);

  // Returned for a successful save or a discard. Clearing the store alone is not
  // enough: reset() to the saved values notifies watch(), and the write that
  // queues would put the draft straight back.
  return useCallback(() => {
    const pending = pendingRef.current;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = undefined;
    pending.values = undefined;
    store.getState().clear();
  }, [store]);
}
