import { ChatThreadSkeleton } from '@/app/components/chat/chat-thread-skeleton';

// The pane beside the inbox rail while a thread or the Everyone pane loads; the
// layout (control panel and rail) stays on screen.
export default function Loading() {
  return <ChatThreadSkeleton />;
}
