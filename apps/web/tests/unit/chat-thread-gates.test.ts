import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ db: {} }));

import { CLOSED_COPY, closedReason, type ClosedReason, type ThreadFacts } from '@/lib/chat/thread';

const open: ThreadFacts = {
  partyDeleted: false,
  companyVerified: true,
  candidateLeft: false,
  context: { kind: 'JOB', jobRemoved: false, moderated: false, status: 'SHORTLISTED' },
};
const job = (c: Partial<Extract<ThreadFacts['context'], { kind: 'JOB' }>>): ThreadFacts => ({
  ...open,
  context: { kind: 'JOB', jobRemoved: false, moderated: false, status: 'SHORTLISTED', ...c },
});
const intern = (subscribed: boolean, f: Partial<ThreadFacts> = {}): ThreadFacts => ({
  ...open,
  ...f,
  context: { kind: 'VIRTUAL_INTERN', subscribed },
});

const table: Array<[string, ThreadFacts, ClosedReason | null]> = [
  ['a shortlisted candidate', open, null],
  ['an interview', job({ status: 'INTERVIEW_SCHEDULED' }), null],
  ['an offer', job({ status: 'OFFER_EXTENDED' }), null],
  ['a hire', job({ status: 'HIRED' }), null],
  ['a subscribed intern', intern(true), null],
  ['a deleted party', { ...open, partyDeleted: true }, 'PARTY_DELETED'],
  ['a revoked employer', { ...open, companyVerified: false }, 'EMPLOYER_UNVERIFIED'],
  ['a job removed after a report', job({ jobRemoved: true, moderated: true }), 'JOB_MODERATED'],
  ['a job the company removed', job({ jobRemoved: true }), 'JOB_REMOVED'],
  ['a candidate who left', { ...open, candidateLeft: true }, 'CANDIDATE_LEFT'],
  ['a submitted application', job({ status: 'SUBMITTED' }), 'NOT_IN_PROCESS'],
  ['a viewed application', job({ status: 'VIEWED' }), 'NOT_IN_PROCESS'],
  ['a rejection', job({ status: 'REJECTED' }), 'NOT_IN_PROCESS'],
  ['a withdrawal', job({ status: 'WITHDRAWN' }), 'NOT_IN_PROCESS'],
  ['no application at all', job({ status: null }), 'NOT_IN_PROCESS'],
  ['an intern who unsubscribed', intern(false), 'NOT_SUBSCRIBED'],
  // Precedence: removing a job closes its applications as REJECTED, and its
  // candidates must still be told why.
  [
    'a removed job whose applications were closed',
    job({ jobRemoved: true, status: 'REJECTED' }),
    'JOB_REMOVED',
  ],
  [
    'a reported job whose applications were closed',
    job({ jobRemoved: true, moderated: true, status: 'REJECTED' }),
    'JOB_MODERATED',
  ],
  [
    'a revoked employer whose job was reported',
    { ...job({ moderated: true }), companyVerified: false },
    'EMPLOYER_UNVERIFIED',
  ],
  [
    'a deleted candidate who had left',
    { ...open, partyDeleted: true, candidateLeft: true },
    'PARTY_DELETED',
  ],
  [
    'a left candidate who was rejected',
    { ...job({ status: 'REJECTED' }), candidateLeft: true },
    'CANDIDATE_LEFT',
  ],
  ['a left intern who unsubscribed', intern(false, { candidateLeft: true }), 'CANDIDATE_LEFT'],
];

describe('closedReason', () => {
  it.each(table)('%s → %s', (_name, facts, reason) => {
    expect(closedReason(facts)).toBe(reason);
  });

  it('gives each party a reason in words for every way a thread closes', () => {
    for (const reason of Object.keys(CLOSED_COPY) as ClosedReason[]) {
      expect(CLOSED_COPY[reason].CANDIDATE).toMatch(/\w/);
      expect(CLOSED_COPY[reason].COMPANY).toMatch(/\w/);
    }
    const covered = new Set(table.map(([, , r]) => r).filter(Boolean));
    expect([...covered].sort()).toEqual(Object.keys(CLOSED_COPY).sort());
  });
});
