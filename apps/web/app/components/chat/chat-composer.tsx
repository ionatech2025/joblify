'use client';

import { useActionState, useState } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { sendChatMessage, type SendMessageResult } from '@/app/actions/chat';
import { useRefreshChatMessages } from '@/lib/query/chat';
import { Field, Input, Select, Textarea } from '@/app/components/ui/form';
import { Button } from '@/app/components/ui/button';

// Message form. Submits through useActionState so the draft survives expected
// failures: Send locks (label flips to "Sending…") while the action is
// pending, an { ok: false } result renders inline next to the button with
// role="alert", and the fields only clear after a confirmed send. The kind
// select carries the flowchart's "share material, orient & communicate
// interview details" — MATERIAL pairs with an attachment link. Only the
// employer gets it: sendChatMessage refuses those kinds from anyone else.
export function ChatComposer({
  chatAreaId,
  asEmployer = false,
}: {
  chatAreaId: string;
  asEmployer?: boolean;
}) {
  const [state, formAction, isPending] = useActionState<SendMessageResult | null, FormData>(
    async (prev, formData) => {
      try {
        return await sendChatMessage(chatAreaId, prev, formData);
      } catch (err) {
        // A thrown failure (offline, DB) would otherwise reach the error
        // boundary and take the typed message with it. A lost seat is returned,
        // not thrown, so it gets its own message. A redirect (signed out) still
        // has to navigate.
        unstable_rethrow(err);
        return {
          ok: false,
          error: 'Your message wasn’t sent. Check your connection and try again.',
        };
      }
    },
    null,
  );
  // The thread renders from React Query now. A Server Action revalidates the
  // *route*, which no longer reaches that cache — so without this your own
  // message would wait up to CHAT_POLL_MS to appear, which is worse than the
  // behaviour polling was added to fix.
  const refreshThread = useRefreshChatMessages(chatAreaId);

  // Controlled values: React 19 resets uncontrolled fields after every form
  // action — success or failure — which is exactly the data loss this
  // composer exists to prevent.
  const [body, setBody] = useState('');
  const [kind, setKind] = useState('TEXT');
  const [attachmentUrl, setAttachmentUrl] = useState('');

  // Clear the draft only once a send is confirmed. Adjusting state during
  // render — guarded so it can't loop — is React's recommended alternative to
  // a setState-in-effect (same pattern as jobs-search.tsx).
  const [handledState, setHandledState] = useState(state);
  if (state !== handledState) {
    setHandledState(state);
    if (state?.ok) {
      setBody('');
      setKind('TEXT');
      setAttachmentUrl('');
      refreshThread();
    }
  }

  return (
    <form action={formAction} noValidate className="mt-6 flex flex-col gap-3">
      <Field label="Message" required>
        <Textarea
          name="body"
          rows={3}
          required
          maxLength={4000}
          placeholder="Write a message…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {asEmployer && (
          <Field label="Type">
            <Select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="TEXT">Message</option>
              <option value="MATERIAL">Material (attach a link)</option>
              <option value="INTERVIEW_DETAILS">Interview details</option>
            </Select>
          </Field>
        )}
        <Field label="Attachment link (optional)">
          <Input
            name="attachmentUrl"
            type="url"
            placeholder="https://…"
            value={attachmentUrl}
            onChange={(e) => setAttachmentUrl(e.target.value)}
          />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={isPending}>
          {isPending ? 'Sending…' : 'Send'}
        </Button>
        {state && !state.ok && (
          <p role="alert" className="m-0 text-sm text-danger">
            {state.error}
          </p>
        )}
      </div>
    </form>
  );
}
