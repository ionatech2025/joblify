// Shared legacy chat rooms, written as raw SQL because the room tables outlive
// their Prisma models. chat-threads-backfill.db.test.ts seeds them and runs
// chat_threads_backfill(); the migration evidence run seeds the same rows into
// a database at the pre-thread schema before applying the thread migration:
//   bun -e "import {LEGACY_ROOMS_SQL} from './tests/unit/helpers/chat-legacy-rooms'; console.log(LEGACY_ROOMS_SQL.join(';\n') + ';')" | psql <url>

const id = (n: number) => `c4a7c4a7-0000-4000-8000-${n.toString().padStart(12, '0')}`;

export const L = {
  acme: id(1),
  globex: id(2),
  ann: id(11),
  ben: id(12),
  cat: id(13),
  dan: id(14),
  eve: id(15),
  fay: id(16),
  ivy: id(17),
  jon: id(18),
  kim: id(19),
  lou: id(20),
  hal: id(21),
  jobR: id(101),
  jobX: id(102),
  jobY: id(103),
  /** Acme's job room: seated, rejected, left and never-seated candidates. */
  roomR: id(301),
  /** Acme's virtual-intern cohort. */
  roomV: id(302),
  /** Globex's job removed after an upheld report; its seats were kept. */
  roomX: id(303),
  /** Globex's job room where nobody is left to read the company's posts. */
  roomY: id(304),
  annUnread: id(501),
  benAdded: id(502),
  fayAdded: id(503),
  annMalformed: id(504),
  louUnread: id(505),
} as const;

export const LEGACY_USER_IDS = [
  L.acme,
  L.globex,
  L.ann,
  L.ben,
  L.cat,
  L.dan,
  L.eve,
  L.fay,
  L.ivy,
  L.jon,
  L.kim,
  L.lou,
  L.hal,
];

/** Body of each legacy message, by id, so a test can name what a thread holds. */
export const LEGACY_MESSAGES = [
  { id: id(401), room: L.roomR, sender: L.acme, at: '10:01', body: 'R acme welcome' },
  { id: id(402), room: L.roomR, sender: L.cat, at: '10:02', body: 'R cat hello' },
  { id: id(403), room: L.roomR, sender: L.ann, at: '10:03', body: 'R ann first' },
  { id: id(404), room: L.roomR, sender: L.acme, at: '10:04', body: 'R acme interview' },
  { id: id(405), room: L.roomR, sender: L.dan, at: '10:05', body: 'R dan question' },
  { id: id(406), room: L.roomR, sender: L.ann, at: '10:06', body: 'R ann second' },
  { id: id(407), room: L.roomR, sender: L.acme, at: '10:07', body: 'R acme final' },
  { id: id(408), room: L.roomR, sender: L.hal, at: '10:08', body: 'R hal note' },
  { id: id(411), room: L.roomV, sender: L.acme, at: '10:01', body: 'V acme announce' },
  { id: id(412), room: L.roomV, sender: L.ivy, at: '10:02', body: 'V ivy hello' },
  { id: id(413), room: L.roomV, sender: L.jon, at: '10:03', body: 'V jon hello' },
  { id: id(414), room: L.roomV, sender: L.acme, at: '10:04', body: 'V acme later' },
  { id: id(421), room: L.roomX, sender: L.globex, at: '10:01', body: 'X globex hello' },
  { id: id(422), room: L.roomX, sender: L.kim, at: '10:02', body: 'X kim reply' },
  { id: id(431), room: L.roomY, sender: L.globex, at: '10:01', body: 'Y globex first' },
  { id: id(432), room: L.roomY, sender: L.globex, at: '10:02', body: 'Y globex second' },
] as const;

const at = (hhmm: string) => `'2026-11-01 ${hhmm}:00'`;

const users: [string, string, 'COMPANY' | 'JOB_SEEKER'][] = [
  [L.acme, 'acme', 'COMPANY'],
  [L.globex, 'globex', 'COMPANY'],
  [L.ann, 'ann', 'JOB_SEEKER'],
  [L.ben, 'ben', 'JOB_SEEKER'],
  [L.cat, 'cat', 'JOB_SEEKER'],
  [L.dan, 'dan', 'JOB_SEEKER'],
  [L.eve, 'eve', 'JOB_SEEKER'],
  [L.fay, 'fay', 'JOB_SEEKER'],
  [L.ivy, 'ivy', 'JOB_SEEKER'],
  [L.jon, 'jon', 'JOB_SEEKER'],
  [L.kim, 'kim', 'JOB_SEEKER'],
  [L.lou, 'lou', 'JOB_SEEKER'],
  [L.hal, 'hal', 'JOB_SEEKER'],
];

const applications: [string, string, string][] = [
  [L.jobR, L.ann, 'SHORTLISTED'],
  [L.jobR, L.ben, 'INTERVIEW_SCHEDULED'],
  [L.jobR, L.cat, 'REJECTED'],
  [L.jobR, L.dan, 'SHORTLISTED'],
  [L.jobR, L.eve, 'SUBMITTED'],
  [L.jobR, L.fay, 'REJECTED'],
  [L.jobX, L.kim, 'REJECTED'],
  [L.jobY, L.lou, 'REJECTED'],
  [L.jobR, L.hal, 'REJECTED'],
];

const seats: [string, string][] = [
  [L.roomR, L.acme],
  [L.roomR, L.ann],
  [L.roomR, L.ben],
  [L.roomV, L.acme],
  [L.roomV, L.ivy],
  [L.roomX, L.globex],
  [L.roomX, L.kim],
  [L.roomY, L.globex],
];

const note = (chatArea: string) => `'{"chatAreaId":"${chatArea}","message":"m"}'`;

export const LEGACY_ROOMS_SQL: string[] = [
  `INSERT INTO users (id, "clerkUserId", email, "userType", "updatedAt") VALUES ${users
    .map(([u, name, type]) => `('${u}', 'legacy_${name}', '${name}@legacy.test', '${type}', now())`)
    .join(', ')}`,
  `INSERT INTO company_profiles ("userId", slug, "companyName", industry, "companySize", description, "verificationStatus", "updatedAt") VALUES
    ('${L.acme}', 'legacy-acme', 'Acme', 'TECHNOLOGY', 'SIZE_1_10', 'x', 'VERIFIED', now()),
    ('${L.globex}', 'legacy-globex', 'Globex', 'TECHNOLOGY', 'SIZE_1_10', 'x', 'VERIFIED', now())`,
  `INSERT INTO job_posts (id, slug, "companyId", title, description, industry, "jobType", status, "deletedAt", "updatedAt") VALUES
    ('${L.jobR}', 'legacy-r', '${L.acme}', 'Role R', 'x', 'TECHNOLOGY', 'FULL_TIME', 'PUBLISHED', NULL, now()),
    ('${L.jobX}', 'legacy-x', '${L.globex}', 'Role X', 'x', 'TECHNOLOGY', 'FULL_TIME', 'ARCHIVED', now(), now()),
    ('${L.jobY}', 'legacy-y', '${L.globex}', 'Role Y', 'x', 'TECHNOLOGY', 'FULL_TIME', 'PUBLISHED', NULL, now())`,
  `INSERT INTO job_reports ("jobPostId", reason, status) VALUES ('${L.jobX}', 'SCAM', 'ACTIONED')`,
  `INSERT INTO resumes (id, "userId", title, "fileBlobUrl", "fileMime", "fileSizeBytes", "updatedAt")
    SELECT gen_random_uuid(), u, 'cv', 'blob', 'application/pdf', 1, now()
      FROM unnest(ARRAY[${applications.map(([, u]) => `'${u}'`).join(', ')}]::uuid[]) u`,
  `INSERT INTO job_applications ("jobPostId", "jobSeekerId", "resumeId", status, "updatedAt")
    SELECT a.job, a.seeker, (SELECT r.id FROM resumes r WHERE r."userId" = a.seeker LIMIT 1), a.status::"ApplicationStatus", now()
      FROM (VALUES ${applications
        .map(([job, u, status]) => `('${job}'::uuid, '${u}'::uuid, '${status}')`)
        .join(', ')}) a(job, seeker, status)`,
  `INSERT INTO chat_areas (id, kind, "companyId", "jobPostId", title, "updatedAt") VALUES
    ('${L.roomR}', 'JOB', '${L.acme}', '${L.jobR}', 'Role R', now()),
    ('${L.roomV}', 'VIRTUAL_INTERN', '${L.acme}', NULL, 'Acme interns', now()),
    ('${L.roomX}', 'JOB', '${L.globex}', '${L.jobX}', 'Role X', now()),
    ('${L.roomY}', 'JOB', '${L.globex}', '${L.jobY}', 'Role Y', now())`,
  `INSERT INTO chat_participants ("chatAreaId", "userId") VALUES ${seats
    .map(([room, u]) => `('${room}', '${u}')`)
    .join(', ')}`,
  // What room-era leaveChat records beside the seat it deletes.
  `INSERT INTO audit_events ("actorId", action, entity, "entityId") VALUES
    ('${L.dan}', 'CHAT_PARTICIPANT_REMOVED', 'chat_area', '${L.roomR}'),
    ('${L.jon}', 'CHAT_PARTICIPANT_REMOVED', 'chat_area', '${L.roomV}')`,
  `INSERT INTO chat_messages (id, "chatAreaId", "senderId", body, "createdAt") VALUES ${LEGACY_MESSAGES.map(
    (m) => `('${m.id}', '${m.room}', '${m.sender}', '${m.body}', ${at(m.at)})`,
  ).join(', ')}`,
  `INSERT INTO notifications (id, "userId", kind, payload, "readAt") VALUES
    ('${L.annUnread}', '${L.ann}', 'CHAT_MESSAGE', ${note(L.roomR)}, NULL),
    ('${L.benAdded}', '${L.ben}', 'CHAT_AREA_ADDED', ${note(L.roomR)}, now()),
    ('${L.fayAdded}', '${L.fay}', 'CHAT_AREA_ADDED', ${note(L.roomR)}, NULL),
    ('${L.annMalformed}', '${L.ann}', 'CHAT_MESSAGE', '{"chatAreaId":{"id":"${L.roomR}"}}', now()),
    ('${L.louUnread}', '${L.lou}', 'CHAT_MESSAGE', ${note(L.roomY)}, NULL)`,
];
