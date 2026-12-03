import type { NotificationKind } from '@prisma/client';
import {
  Bell,
  BriefcaseBusiness,
  CalendarCheck,
  Mail,
  MailCheck,
  MessageSquareText,
  MessagesSquare,
  Send,
  Share2,
  ShieldCheck,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react';

export type NotificationAudience = 'JOB_SEEKER' | 'COMPANY';

type Payload = Record<string, unknown>;
type Destination = (payload: Payload) => string | null;

function under(prefix: string, field: unknown): string | null {
  return typeof field === 'string' && field !== '' ? prefix + encodeURIComponent(field) : null;
}

const application: Destination = (p) =>
  under('/jobseeker/applications/', p.applicationId) ?? '/jobseeker/applications';
const applicants: Destination = (p) => under('/company/applicants/', p.jobId);
const jobPage: Destination = (p) => under('/jobs/', p.jobSlug);
const subscribers: Destination = () => '/company/jobseekers?filter=subscribed';
// A thread-era chat payload names the thread and its area (`chatThreadId`,
// `areaId`). A room-era one names only the area as `chatAreaId`: the candidate's
// /jobseeker/chats/<area> resolves to their own thread, and the company's
// /company/chats/<area> is the job's inbox.
const chat: Destination = (p) =>
  under('/jobseeker/chats/', p.chatThreadId) ?? under('/jobseeker/chats/', p.chatAreaId);
const companyChat: Destination = (p) => {
  const area = under('/company/chats/', p.areaId);
  const thread = under('/', p.chatThreadId);
  return area && thread ? area + thread : under('/company/chats/', p.chatAreaId);
};

/**
 * The destinations follow the payloads the writers in app/actions actually
 * store: a company's withdrawal notice carries no jobId and a closed or removed
 * job's notice no jobSlug (its page is gone), so those rows open nothing rather
 * than a broken link.
 */
export const NOTIFICATION_KIND: Record<
  NotificationKind,
  { label: string; icon: LucideIcon; opens: Partial<Record<NotificationAudience, Destination>> }
> = {
  APPLICATION_SUBMITTED: {
    label: 'Application submitted',
    icon: Send,
    opens: { JOB_SEEKER: application, COMPANY: applicants },
  },
  APPLICATION_STATUS_CHANGED: {
    label: 'Application update',
    icon: BriefcaseBusiness,
    opens: { JOB_SEEKER: application, COMPANY: applicants },
  },
  NEW_APPLICANT: { label: 'New applicant', icon: UserPlus, opens: { COMPANY: applicants } },
  INTERVIEW_SCHEDULED: {
    label: 'Interview scheduled',
    icon: CalendarCheck,
    opens: { JOB_SEEKER: application, COMPANY: applicants },
  },
  INVITATION_RECEIVED: {
    label: 'Invitation',
    icon: Mail,
    opens: { JOB_SEEKER: () => '/jobseeker/subscriptions' },
  },
  ACCOUNT_UPDATE: { label: 'Account', icon: ShieldCheck, opens: {} },
  SYSTEM: { label: 'System', icon: Bell, opens: { JOB_SEEKER: jobPage, COMPANY: jobPage } },
  JOB_SHARED: { label: 'Job shared with you', icon: Share2, opens: { JOB_SEEKER: jobPage } },
  CHAT_AREA_ADDED: {
    label: 'Added to a chat',
    icon: MessagesSquare,
    opens: { JOB_SEEKER: chat, COMPANY: companyChat },
  },
  CHAT_MESSAGE: {
    label: 'New chat message',
    icon: MessageSquareText,
    opens: { JOB_SEEKER: chat, COMPANY: companyChat },
  },
  NEW_SUBSCRIBER: { label: 'New subscriber', icon: Users, opens: { COMPANY: subscribers } },
  INVITATION_RESPONDED: {
    label: 'Invitation answered',
    icon: MailCheck,
    opens: { COMPANY: subscribers },
  },
};

type KindEntry = (typeof NOTIFICATION_KIND)[NotificationKind];

/**
 * A tab still running the previous deploy can be sent a kind this build has
 * never heard of; it shows the raw kind and opens nothing instead of failing
 * the whole list.
 */
export function notificationKind(kind: string): KindEntry {
  return Object.hasOwn(NOTIFICATION_KIND, kind)
    ? NOTIFICATION_KIND[kind as NotificationKind]
    : { label: kind, icon: Bell, opens: {} };
}

export function notificationHref(
  n: { kind: string; payload: Payload },
  audience: NotificationAudience,
): string | null {
  return notificationKind(n.kind).opens[audience]?.(n.payload) ?? null;
}
