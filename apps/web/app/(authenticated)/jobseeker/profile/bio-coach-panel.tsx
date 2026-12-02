'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { useState } from 'react';
import Link from 'next/link';
import { MessageSquareText, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button, IconButton } from '@/app/components/ui/button';
import { EmptyState } from '@/app/components/ui/empty-state';
import { Input } from '@/app/components/ui/form';
import { useProfileDraftStore } from '@/lib/stores/profile-draft';
import { useOwnsDrafts } from '@/lib/use-form-draft';

const SIGN_IN_AGAIN = `/sign-in?redirect_url=${encodeURIComponent('/jobseeker/profile')}`;

// The heavy half of the bio coach: everything that needs the AI SDK. Split out
// of bio-coach.tsx so `@ai-sdk/react` + `ai` (83 KB gzip, measured) live in
// their own chunk, fetched when someone opens the panel instead of on every
// load of the profile page — which is where onboarding drops people.
export function BioCoachPanel({
  currentBio,
  onClose,
}: {
  currentBio: string;
  onClose: () => void;
}) {
  const [input, setInput] = useState('');
  const draftBio = useProfileDraftStore((s) => s.draft.bio);
  const owned = useOwnsDrafts();
  const effectiveBio = owned && draftBio && draftBio.trim().length > 0 ? draftBio : currentBio;
  const { messages, sendMessage, status, error, regenerate, clearError } = useChat({
    transport: new DefaultChatTransport({
      api: '/api/v1/ai/bio-coach',
      body: { currentBio: effectiveBio },
    }),
  });

  const streaming = status === 'streaming' || status === 'submitted';
  // useChat gives no status code: a failed response's body becomes the message,
  // and the route answers a lapsed session with { error: 'unauthenticated' }.
  const signedOut = error?.message.includes('"unauthenticated"') ?? false;

  return (
    <section className="rounded-card border-border bg-brand-subtle shadow-soft mt-4 border p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <strong className="text-fg">Bio coach</strong>
        <IconButton
          type="button"
          size="sm"
          variant="ghost"
          label="Close bio coach"
          onClick={onClose}
        >
          <X />
        </IconButton>
      </div>

      {/* aria-live so the streamed reply is announced; without it a screen
          reader user gets silence while the text fills in. */}
      <div
        aria-live="polite"
        aria-busy={streaming}
        className="mb-4 flex max-h-80 flex-col gap-2 overflow-auto"
      >
        {messages.length === 0 && !streaming ? (
          <EmptyState
            size="sm"
            icon={<MessageSquareText />}
            title="Ask for a rewrite"
            description="Describe the tone or role you're aiming for and the coach will redraft your bio."
            className="bg-surface/60 border-none"
          />
        ) : null}

        {messages.map((m) => (
          <div
            key={m.id}
            className={cn(
              'rounded-card max-w-[85%] px-3.5 py-2 text-sm whitespace-pre-wrap',
              m.role === 'user' ? 'bg-ink text-ink-fg self-end' : 'bg-surface text-fg self-start',
            )}
          >
            {m.parts.map((part, i) =>
              part.type === 'text' ? <span key={i}>{part.text}</span> : null,
            )}
          </div>
        ))}

        {streaming ? <p className="text-fg-subtle m-0 text-sm">thinking…</p> : null}
      </div>

      {/* The route rate-limits and the Gateway can fail; without this the
          "thinking…" line just disappears and the user is left with silence. */}
      {signedOut ? (
        <p role="alert" className="text-danger m-0 mb-3 text-sm">
          Your session has ended.{' '}
          <Link href={SIGN_IN_AGAIN} className="underline">
            Sign in again
          </Link>{' '}
          to keep using the coach.
        </p>
      ) : error ? (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <p role="alert" className="text-danger m-0 text-sm">
            The coach couldn&apos;t respond. It may be busy — try again in a moment.
          </p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              clearError();
              void regenerate();
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!input.trim()) return;
          void sendMessage({ text: input });
          setInput('');
        }}
        className="flex gap-2"
      >
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-label="Ask the bio coach"
          placeholder="Ask anything — 'make my bio more impactful'"
          className="flex-1"
        />
        <Button type="submit" disabled={streaming || !input.trim()}>
          Send
        </Button>
      </form>
    </section>
  );
}
