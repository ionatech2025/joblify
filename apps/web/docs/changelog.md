# Changelog

## 2026-12-09 — Home page canonical, sitemap and site name

- **The home page named the wrong canonical URL:** the root layout's relative `canonical: './'`
  resolved to `https://www.joblify.work/index` on `/`, a second URL that also answers 200. The home
  page now sets `canonical: '/'`. `tests/e2e/critical-paths.spec.ts` checks it.
- **The sitemap drops closed jobs:** jobs whose application deadline has passed leave
  `/sitemap.xml`, as they already left the home page and `/jobs`. Their pages stay up and still say
  that applications are closed.
- **Site name and logo:** the home page carries `WebSite` and `Organization` JSON-LD, which Google
  reads for the site name above each result and the logo beside it.

## 2026-12-09 — Returning people keep their accounts on production Clerk

- **Sign-in no longer loops for returning people:** the production Clerk instance gives everyone who
  signs up again a new Clerk ID. Their existing row still held their email, which is unique among
  active rows, so creating a row for the new ID failed, `currentUser()` returned null, and gated
  pages sent them back to sign-in. The webhook upsert failed the same way.
- **Fix:** the first sign-in and the `user.created`/`user.updated` webhook relink that row to the new
  Clerk ID (`lib/claim-orphaned-user.ts`), so the person keeps their profile, applications and
  chats. It claims only for a verified email whose old Clerk ID gets a 404 with the
  `resource_not_found` code from the current instance. It claims nothing if Clerk still has the old
  account, answers with any other 404, or the lookup fails. Each claim logs a warning with the row
  ID and both Clerk IDs.
- **Time-boxed, Production only:** the claim runs only until the ISO date-time in
  `CLERK_ORPHAN_CLAIM_UNTIL`, and an unset, unparseable or past value turns it off. It also stays off
  unless `CLERK_SECRET_KEY` is a live (`sk_live_`) key. Only Production sets it, because previews keep the dev Clerk keys but share the production database. A preview
  sign-in would otherwise move a production row to a dev ID. See ADR-0002.

## 2026-12-09 — The CSP follows the Clerk key

- **Clerk's origin comes from the publishable key:** the enforced and Report-Only CSPs allow the
  dev wildcard `https://*.clerk.accounts.dev` plus the frontend API origin decoded from
  `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, in `script-src`, `connect-src` and `frame-src`. Switching
  production to the `pk_live` key for joblify.work and rebuilding allows `https://clerk.joblify.work`
  with no edit. Before, the origin was a manual edit, and a key switch without it would have
  blocked clerk-js and broken sign-in. With today's `pk_test` key the policy is unchanged.

## 2026-12-09 — Sign-in and sign-up load again

- **Broken since #133 (deployed 2026-12-02):** `/sign-in` and `/sign-up` showed "could not load"
  for everyone, and the console logged "useSession can only be used within the `<ClerkProvider />`".
  The Dependabot group bump moved `@clerk/nextjs` to 6.39.9, which needs `@clerk/clerk-react`
  ^5.61.12, while ours stayed at 5.61.10, so bun installed a second copy under `@clerk/nextjs`. The
  provider came from one copy and `<SignIn>`, `<SignUp>` and `<UserButton>` from the other, and
  React contexts are not shared across copies.
- **Fix:** `clerk-runtime.tsx` imports the widgets from `@clerk/clerk-react`, the provider's own
  package, so a version split cannot separate them again. `tests/unit/clerk-boundary.test.ts`
  fails if the runtime or provider imports values from `@clerk/nextjs`.

## 2026-12-04 — Job removal races

- **A removed job keeps its candidates closed:** a company moving a rejected candidate back to
  Shortlisted at the moment the job is removed is now refused, instead of leaving them shortlisted on
  a job that no longer exists.
- **Safety reviews no longer fail at night:** removing a reported job, or revoking a company, skips
  the safety warning for deleted accounts, which the 02:00 UTC purge may be deleting at that moment.

## 2026-12-04 — Private chat threads: audit fixes

- **Leaving keeps your place:** Leave chat and Reopen chat refresh the page in place, so keyboard and
  screen-reader focus stays on the button instead of jumping to the top of the page.
- **No deadlock with the nightly cleanup:** removing a job no longer locks or closes the applications
  of deleted accounts, which the 02:00 UTC retention run may be deleting at the same moment. It still
  locks every live candidate's, so a rejected candidate moved back meanwhile is closed too.
- **Leaving says so:** leaving or reopening a chat shows a short confirmation that screen readers
  announce.
- **Runbooks:** the incident steps now say never to roll back past the private chat switch.

## 2026-12-03 — Private chat threads: late room posts

- **What the old build wrote during the switch:** it served until deploy 2 finished building, so a
  message it took in those minutes was only in the old room. Migration
  `20261203170000_chat_threads_stragglers` copies those into the private conversations. A candidate
  whose chat is closed now (left, out of the job's process, or not subscribed as an intern) gets no
  late copy. On a deadlock or lock timeout it retries up to six times instead of failing the deploy.
  The old rooms are unchanged.

## 2026-12-03 — Private chat threads, deploy 2: the switch

- **One private conversation per candidate:** a job chat, and a virtual-intern chat, is now between
  the company and one candidate. Candidates no longer share a room, see each other's messages, or
  see what the company tells the others. Shortlisting someone opens their conversation (PRO, when
  the job has chat on), and so do **Start** in the inbox and **Message** on the applicants board.
- **The company's inbox:** `/company/chats/<area>` lists a job's conversations by last activity,
  with the stage, a dot where the candidate wrote last, and who can still be messaged. **Everyone**
  sends one message to every open conversation, as a private copy marked "Sent to everyone". A
  candidate shortlisted later does not see earlier ones.
- **Closing is worked out, not written:** one rule (`closedReason`) closes a conversation for a
  deleted account, a revoked employer, a job removed after a report or by its company, a candidate
  who left, an application out of the chat stages, or an ended subscription. The send decides it under
  locks, so no message lands after the change that closes it. Candidates keep reading a closed conversation, with the safety warning above it. Re-shortlisting reopens it. Only the
  candidate can undo leaving.
- **A moderated job's company reads nothing (issue #138):** after an upheld report its inbox, Everyone
  pane, conversations, poll and chats list show no names, messages or counts, and it can start no
  conversation. Nor can it on a job it removed itself.
- **The company hears a reply:** a candidate's message notifies the company, at most one unread row
  per conversation. The notification does not store who wrote: it would outlive an upheld report or a
  deleted account. Notifications open the conversation. A link from before the switch opens the
  reader's own conversation, or not found.
- **No e-mail in chat:** a candidate without a name on file is "Job seeker" in chat. Their e-mail is
  no longer selected, because an intern who only subscribed has not given it to the company.
- **Removing a job closes its chats in order:** `closeOpenApplications` locks the job's applications
  by id first, so it cannot deadlock with a message to everyone, and no message reaches a hired
  candidate after their job is removed.
- **Removed:** chat seats and every path that kept them in step, the `ChatParticipant` and
  `ChatMessage` models, and `scripts/cleanup-stale-chat-seats.ts`. Their tables stay until deploy 3.
- **Also:** the data export holds a candidate's conversations with both sides of them, and the
  privacy policy no longer says other candidates see your name in a chat. Migration
  `20261202140000_chat_threads_catch_up` copies what the old code wrote since deploy 1. The next
  release copies what it wrote while this one was building: see `docs/OPERATIONS.md`, Private chat
  threads. Roll forward only.

## 2026-12-03 — Private chat threads, deploy 1: the tables

- **New tables, nothing reads them yet:** `chat_threads` (one conversation between a chat area's
  company and one candidate) and `chat_thread_messages`, with a partial unique index that keeps one
  unread chat notification per person per thread. No existing table gains a column, so previews,
  which share the production database without running migrations, keep working.
- **The shared rooms are copied, not moved:** `chat_threads_backfill()` gives every candidate who
  held a seat or posted a thread, moves their own messages into it under the same id, and copies
  each company message into the threads of the candidates who could read it. Chat notifications
  gain the reader's thread id. The migration runs it once, and deploy 2 runs it again for whatever
  the old code writes in between. A rerun adds nothing. See `docs/DATABASE.md`, Private chat
  threads, and `docs/adr/ADR-0001-private-chat-threads.md`.
- **Leaving is recorded on the thread:** `leaveChat` marks the candidate's private thread in the
  same transaction that removes their seat, so a candidate who leaves before the switch stays left.
- **Safe under live traffic:** the copy runs in its own migration, so creating the tables does not
  hold locks while data copies. Times are written in UTC whatever the server's timezone, and a
  candidate shortlisted while the copy runs keeps their chat link.

## 2026-12-02 — A page for each application

- **Application page:** `/jobseeker/applications/<id>` shows a candidate what they applied for and
  where it stands: the job as the database holds it (title, company, location, description), even
  after the job was closed, archived or deleted, the date applied, the cover letter, a download link
  for the résumé sent, and the status in the list's words. Withdraw works as on the list, with the
  same confirm and the status on screen. Another user gets not-found.
- **Older applications can be found:** the status filter on `/jobseeker/applications` and
  `GET /api/v1/applications?status=` runs in the query, so an interview or offer older than the
  newest 50 shows under its status. The menu counts every status in the history and uses the words
  the rows use ("Not selected", not "Rejected").
- **Links open the application:** list rows, status notifications, the status-change email and the
  apply confirmation open the application page instead of the public job page or the whole list.
- **Plain failures:** the daily digest toggle and the data export button read failures through
  `errorMessage()`. The export says it allows two downloads a day instead of "rate-limited".

## 2026-12-02 — Owner decisions: applicant privacy, Uganda data protection, sessions

- **A removed job hides its applicants:** when an admin removes a job after a report, the company's
  applicants page shows only the job and how many people applied. Names, emails, cover letters and
  résumés are no longer shown, and the résumé route returns 404 for a résumé that reached the
  company only through that job. A job the company deleted itself keeps its read-only board.
- **Uganda in the privacy policy:** a new section says Uganda's Data Protection and Privacy Act,
  Cap. 97, applies to Ugandan users' data, and maps its rights to what the product does: data
  export for access, profile editing for correction, account and résumé deletion, and the digest
  switch and Cookie settings for objection. It says the data is stored outside Uganda and promises
  to report a breach to the Personal Data Protection Office, and to email the people affected,
  without delay. It claims no registration. `docs/OPERATIONS.md` has the breach runbook. Both
  need counsel review before launch.
- **Session controls recorded:** `docs/AUTH.md` and `docs/SECURITY.md` say the app keeps Clerk's
  default of no inactivity timeout, so WCAG 2.2 SC 2.2.1 has no timeout to warn about, and that
  **Manage account**, then **Security**, then **Active devices** lets people see and end their
  sessions (OWASP ASVS 5.0). AUTH.md says what to build if an inactivity timeout is turned on.

## 2026-12-02 — What a form says when it fails

- **One error mapper:** every form and button that calls a Server Action reads a failure through
  `errorMessage()` in `lib/action-result.ts`. A reason the action returned shows as written. A
  fault reads "Something went wrong on our side", says what was typed is still there on a form,
  and asks for a retry. A dropped connection reads as a connection problem. No form shows React's
  production paragraph, "Failed to fetch" or a raw server message any more.
- **Redirects are not errors:** Next ends an action that redirects by rejecting its promise. The
  mapper rethrows it, so an expired session goes to sign-in, and creating a chat area, accepting
  an invitation or following a company without a profile no longer shows a "NEXT_REDIRECT" toast.
  The apply form keeps its own wording and lets the redirect through too.
- **Real reasons:** the résumé builder returns its 10-résumé limit instead of throwing it, so a
  jobseeker at the limit is told why. The save-job star no longer blames the connection for a
  reason the server gave.
- **The profile form** no longer blames Bio, Education or Skills for a server fault.
- **Saved drafts stay gone:** after a save or Discard, the profile, post-job, company settings and
  employer setup forms no longer put the values straight back as a draft.
- **Admin decisions:** a failed rejection, revocation or job removal reopens the reason form with
  the reason the admin typed, and a job removal keeps its "also revoke" tick.
- **Résumé downloads:** a failed download opened from a link shows a short page (session ended
  with a sign-in link, no longer available, wait a few minutes, or try again) instead of raw JSON.
- **Bio coach:** a lapsed session says the session ended and links to sign in, instead of "busy,
  try again".

## 2026-12-02 — Email and notification reliability

- **Refused emails are seen:** the status-change, apply-confirmation and company-verification
  emails go through one `sendEmail` helper that throws when Resend answers with an error, so a
  refused offer or interview email is logged and reported to Sentry instead of vanishing. Status
  emails carry an idempotency key per change (`status/<applicationId>/<status>/<changedAt>`), so a
  retry cannot repeat one but a rejection made again after a restore is still sent.
- **One bounce is not forever:** changing the primary email clears the bounce suppression, so the
  candidate gets interview, offer and status emails again. `/jobseeker/applications` says when
  email to their address bounced and that changing it under Manage account starts email again.
- **A spam click stops only the digest:** a complaint switches the daily digest off, like the
  one-click unsubscribe, and is audited; transactional emails keep arriving. A migration moves
  addresses suppressed for a complaint onto the new rule.
- **One-click unsubscribe always works:** the RFC 8058 POST is no longer limited per IP, so mail
  providers sending many unsubscribes from shared addresses no longer get a 429 (shown as raw JSON
  to someone confirming on the page). The signed token remains the guard.
- **Chat messages notify:** when the company posts in a chat, everyone else in it gets a "New chat
  message" notification that opens the chat, at most one unread per chat so a busy room cannot
  flood the list. Candidate messages notify nobody.
- **Saved searches:** a salary bound above 2,000,000,000 (which the search refuses) can no longer be
  saved, and the digest ignores one saved earlier instead of failing that person's digest.
- **Copy says what happens:** the company page no longer promises followers a notification when a
  role is published, the digest setting says someone with no saved search gets the newest roles,
  and the saved-searches page says matches are emailed only while the digest is on.

## 2026-11-29 — Application lifecycle

- **No lost offers:** withdrawing sends the status on the candidate's screen and is refused with
  "changed, refresh" when the company has moved the application since. The confirm names the
  current status. A recruiter's stage move likewise sends the stage on the board, so a stale board
  cannot pull a rejected candidate back to Interview.
- **A revoked company cannot reach its candidates:** moving an applicant needs a verified company,
  checked under a lock inside the write as publishing is, and a refused move sends no notice or
  email (#130).
- **Offer and Hired ask first:** both email the candidate, so the board confirms them the way it
  already confirmed Reject.
- **Deleted and removed jobs close their applications:** a company deleting a job, or an admin
  removing one after a report, closes its open applications as Not selected. Candidates of a
  deleted job are told their application was closed; a removed job's applicants already get the
  safety warning. Revoking a company still only archives its jobs. The applicants board stays open
  read-only for deleted and archived jobs, the jobs list shows deleted posts under Archived, and the
  delete confirm says what happens to the applications.
- **The board's cap counts open applications:** with closed stages hidden, the 200-row cap no
  longer fills with hidden Hired, Rejected and Withdrawn rows, so the oldest open applicants stay
  reachable.
- **Cover letters:** the server counts a line break as one character, as the form's counter does,
  so a letter that fits the counter is no longer refused as "Invalid application data.".
- **Matches** leaves out jobs past their deadline, jobs already applied to, and jobs whose company
  deleted its account.
- **Apply errors:** a dropped connection or a server fault shows a plain message asking to submit
  again, not "Failed to fetch" or React's production paragraph. A retry that finds the application
  says it was received and links to it.

## 2026-11-29 — Admins can revoke a verified company

- **Revoke a company:** the admin page lists the 50 most recently verified companies with their
  live job count. Revoke asks for a reason and sets the company to rejected with it. The company
  console then sends the company to `/employer-setup`, which shows the reason and lets it
  resubmit. Removing a reported job can revoke its company in the same decision, with the same
  reason.
- **What a revocation does:** the company's published jobs are archived, so they leave search,
  the job pages and the digest. Everyone who applied to them gets the safety warning a job removal
  already sends. The company is told why in a notification. Archived jobs are kept, so a company
  cleared on appeal can publish them again once it is verified.
- **A revoked company is cut off:** nobody can post in its job or virtual-intern chats, and the
  candidate's chat page says the employer is no longer verified. Posting, publishing, inviting and
  sharing were already limited to verified companies. A publish that races a revocation now
  re-checks verification under a lock in its own write, so it can no longer leave a live job.
- **The company is told why a job was removed:** the notification for a removed job now includes
  the admin's reason.
- **Race-safe and audited:** a revocation from the list applies only to the profile version the
  page loaded, and one from a report only while the company is still verified, so a second admin
  or a stale tab is refused. It is audited as the new `COMPANY_VERIFICATION_REVOKED` action
  (migration `20261129120000_audit_action_company_verification_revoked`, expand-only).

## 2026-11-29 — Account and privacy integrity

- **Hiring needs its own account:** the employer setup form no longer turns an admin, or a
  jobseeker who has a profile, into a company. Both see a message to hire from a separate account,
  so a jobseeker keeps their applications page and an admin keeps the console. A new account with
  no jobseeker profile can still set up a company.
- **Deleted jobseekers leave employers at once:** they drop off applicant boards straight away,
  companies can no longer download their résumés, and a status change on their applications is
  refused, so nothing more is emailed to them or seats them in a chat. The 30-day retention sweep
  is unchanged.
- **Résumé uploads:** a file whose row fails to save is deleted from storage instead of being left
  where no erasure could reach it, and a failed registration no longer uploads a second copy. The
  "up to 10 résumés" message now reaches the user in production.
- **Profile drafts:** a draft typed against an older save (for example on another device) is
  discarded instead of being restored over the newer profile.
- **Recruiter notes:** the board says the candidate can get a copy of the notes if they request
  their data, instead of calling them private. The data export still includes them.
- **Profile visibility:** the control names everyone who can see a private profile (companies you
  apply to, subscribe to, or accept an invitation from) and where a public one is listed.
- **Portfolio link:** only http(s) addresses are accepted, through the `httpUrl` helper now shared
  from `lib/validation/http-url.ts`.
- **Cookie settings:** a footer control reopens the consent banner, so analytics consent can be
  withdrawn; withdrawing reloads the page so analytics and session replay stop. The banner closes
  even when the browser refuses localStorage.

## 2026-11-26 — Chat integrity and scam containment

- **Only the employer sends interview details:** in a chat, "Interview details" and "Material"
  messages come only from the company that owns the chat. A candidate's composer no longer offers
  them, and the server refuses them. Every company message carries an "Employer · <company>"
  marker, so a candidate who renames themselves "Acme HR" still reads as a candidate.
- **Candidates are anonymous to each other:** a job chat holds every shortlisted candidate, and
  each now sees the others as "Candidate", in the page and in the poll. The company still sees
  names.
- **A removed job closes its chat:** nobody can post in the chat of a job whose posting was
  removed, so a company removed for fraud cannot keep messaging the shortlist. The candidate's
  chat page says so. It names a safety review only when a report on the job was upheld.
- **Leave a chat:** a candidate can leave any chat from its page, after a confirm. Only their own
  seat goes, recorded as the new `CHAT_PARTICIPANT_REMOVED` audit action. A send from a seat that
  is gone now says "You no longer have access to this chat." instead of blaming the connection.
- **Virtual-intern chat needs consent:** a company can seat a virtual intern in its chat only if
  they subscribe to it as one. The talent directory's "Add to VI chat" shows only for them.
- **No re-invite after a no:** a company cannot invite a seeker again for 30 days after the seeker
  declined its last invitation, and is told from which date it can.
- **Job shares are limited:** a company can share 30 jobs a day (`shareJobLimit`), only with a
  public profile or one of its subscribers, and the same job only once per seeker.
- **Job page:** the employer's name links to its company page when the company is verified, and
  one line by Apply says Joblify employers never ask you to pay to apply or for an interview,
  above the existing report control.

## 2026-11-26 — Job search filters, counts and salary sort give correct results

- **Salary keeps the keyword:** a salary bound no longer drops the search terms. A search for
  "nurse" with a minimum salary returned every salaried job, because the Postgres fallback that
  production runs let the salary clause replace the keyword clause. The salary bound now applies
  together with the keyword and every other filter. Algolia already did this.
- **Shilling amounts:** salary bounds accept 0 to 2,000,000,000 a year, decimals included, so
  typical annual pay in Ugandan shillings works. The old cap was 10,000,000, and going over it
  showed "Search is unavailable". An amount out of range now gets a message under the salary
  fields, and the search runs without that bound. Amounts are compared as entered. There is no
  currency conversion, so a bound also matches jobs paid in other currencies.
- **Counts match the list:** jobs past their application deadline are no longer counted or
  paged, so "N jobs" matches the results and no page comes back short. A job stays listed through
  its whole deadline day (UTC). With Algolia configured, the daily reconcile run removes jobs that
  closed since the last run.
- **Highest salary:** jobs without a salary now come last instead of first.

## 2026-11-26 — Unread notifications in the header, cleared in one click

- **Header bell:** a signed-in user sees how many notifications are unread from any page, on a
  bell between Dashboard and the avatar (before the avatar on phones). It opens
  `/dashboard/notifications`, which sends each role to its own list and shows an unverified
  company its list inline. The count comes from the same cached rows as the list, so it moves
  the moment a row is read. Screen readers hear the exact number in the link's name.
- **Opening a notification marks it read:** each row is now one link to the place it is about,
  replacing six per-kind action links that never cleared the row. Middle click counts too.
- **All / Unread and Mark all as read:** the list filters to unread rows and clears a backlog in
  one click through the new `POST /api/v1/notifications/read-all`. A notification that arrives
  after the list was drawn stays unread, and repeating the call changes nothing.
- **Kind icons:** each row leads with an icon for its kind. Labels, icons and destinations live in
  one registry keyed by the database enum, so a new kind fails the build until it is described.
- **Phones:** the theme control moves into the menu panel so the signed-in header still fits at
  200% text. The console module bar no longer repeats the count as a pip.
- **Account switch:** signing out, or in as someone else, in the same tab now drops the previous
  account's cached data instead of showing its notifications for a moment.

## 2026-11-14 — Company LinkedIn links must be http(s) too

- The company website rule now also covers the LinkedIn field, through one shared `httpUrl` schema
  helper: zod's `.url()` accepts `javascript:` and `data:` links, and any stored company URL may end
  up in an `href`. LinkedIn is not rendered as a link today, so this closes the gap before it can be.

## 2026-11-14 — Deadline day stays open, and withdrawals cannot overwrite a decision

- **Deadline day:** a job that says "Apply by Nov 14" now accepts applications through the whole
  of Nov 14 (UTC). Before, every check compared the stored UTC-midnight date with "now", so the
  job closed as the deadline day began, and a company could not set today as the deadline. One
  rule in `lib/jobs/deadline.ts` now serves the apply action, job edits, search, the home and
  company pages, similar jobs, saved jobs and the company jobs list. The form says the deadline
  is inclusive.
- **Withdraw race:** a withdrawal applies only to the status the candidate saw, so a recruiter's
  decision that lands in between is no longer overwritten.

## 2026-11-14 — Session, draft privacy and action robustness (phase 5b)

- **Drafts survive an expired session, and only their owner sees them:** signing back in returns
  you to the page and restores your draft. Drafts are wiped on an explicit sign-out, on account
  deletion and when a different person signs in; a second open tab drops them when another person
  signs in; the apply form and bio coach no longer show a draft before its owner is confirmed.
- **Résumé deletion** never leaves the file behind when storage fails, and an application in
  flight cannot point at a résumé whose file is being deleted.
- **Apply** no longer uses up the daily limit on refused attempts, and a double submit succeeds
  once instead of erroring.
- **Account deletion** no longer shows a "Delete failed" toast after it succeeded.
- **Digest email** cannot send twice in a day, no longer marks failed sends as sent, and paces
  sends within Resend's rate limit. The retention sweep gets past users whose files are stuck.

## 2026-11-14 — Applicant pipeline integrity (phase 3)

- **Board shows the server's truth:** sort changes, new applicants and saved notes appear without a
  reload; tabbing through an unedited note never overwrites a newer one; focus follows a moved card.
- **Race-safe status changes:** a status write applies only to the status the recruiter saw, so a
  candidate's withdrawal can no longer be overwritten.
- **Chat seats follow status:** rejected, withdrawn or demoted candidates leave the job chat, and
  only shortlisted-or-later applicants can be added (row-locked against a concurrent rejection).
  `scripts/cleanup-stale-chat-seats.ts` reports, and with `--apply` removes, seats left over from
  before this change (owner action, see `docs/OPERATIONS.md`).
- **Honest email:** candidates are emailed for real progress or a decision, with a considerate
  rejection message, and when an offer, hire or rejection is reversed.
- **Job edits:** closing or extending a job no longer uses the daily posting limit; expired jobs can
  be closed or extended and show an Expired badge; failed skill extraction retries under its own
  limit; draft pages no longer stay hidden after publishing; messages follow the saved status.
- **Invitations:** duplicates say so, and an accepted invite is never reset.

## 2026-11-14 — Company verification lifecycle and safe admin decisions (phase 4)

- **Rejection with a reason:** admins must give one; the company sees it on its setup page and by
  email, fixes its details and resubmits for review. Approval sends an email too.
- **Verified identity lock:** a verified company can no longer change its name or website; the
  settings form shows both as read-only text. Legacy imported rows still save their other fields.
- **Race-safe decisions:** an approval or rejection applies only to the exact pending profile the
  admin reviewed (bound to `updatedAt`); a stale tab gets "reload" instead of approving a profile
  that changed or was already decided. Report resolutions are race-safe in the same way.
- **Reported jobs:** removal needs a reason and sends every applicant a safety notice.
- **Admin queue:** shows the full company details and any previous rejection reason, and keeps
  keyboard focus in place after each decision. Company websites must be http(s).
- **Migration** `20261114120000_company_verification_review`: two nullable columns
  (`rejectionReason`, `reviewedAt`) on `company_profiles`, expand-only.

## 2026-11-14 — Reading layout and trust signals on job pages (layout phase)

- **Job page layout:** on desktop the description keeps a 65ch measure and the apply panel sits
  in a sticky side column, so applying never means scrolling to the end; it stops sticking on
  viewports under 32rem tall. Phones keep the single column.
- **Trust line:** the job header says "Verified employer" when an admin verified the company,
  and shows the posting date next to the deadline.
- **Reading measure:** a new `.measure` class caps running text at 65ch on the legal, about and
  accessibility pages (they ran at about 90 characters a line on desktop).

## 2026-11-14 — Truthful, accessible jobseeker flow (phase 5a)

- **Deadlines:** a job past its deadline says "Applications closed on <date>" on the job page, the
  apply panel and the apply page, and drops out of similar jobs. Saved jobs that close stay
  listed with a "No longer accepting applications" badge instead of vanishing.
- **Honest copy:** the withdraw confirm says you cannot apply again; status notifications name
  the job and company and link to the application; applying twice lands on an announced
  "already applied" banner.
- **Focus and announcements (WCAG 2.4.3, 4.1.3, 1.3.1):** removing a row keeps focus in the list,
  pending buttons use `aria-disabled`, chat is a `role="log"`, unread notifications and the
  submitted banner are announced, and background refreshes are silent.
- **Chat resilience:** a failed send keeps the typed message with an inline error; polling backs
  off to at most two minutes while refreshes fail and stops with a clear message on a 404.
- **Résumé detour:** "Upload one" from the apply form returns to the application.

## 2026-11-14 — Adaptive console chrome and a resilient error shell (phase 2)

- **Short and narrow screens:** on landscape phones and at 400% zoom the header, module nav and
  control panel scroll with the page instead of pinning over it, and below `sm` the wrapped
  control panel does too. Measured on the real components: 320x256 went from 24 focused fields
  hidden under chrome to none, and 844x390 from 12 to none.
- **Save bar stays reachable:** `<DirtyBar>` publishes `--dirty-bar-h`; focus scrolling and the
  toaster clear it, so a persistent error toast no longer covers Save or Discard.
- **Assistive tech:** unread counts are read out in full, filter menu items expose `aria-checked`,
  and the active sort column says its direction.
- **Errors:** "Try again" now calls `retry` (refetch, then re-render) instead of `reset`, and
  failures under `/company`, `/jobseeker`, `/admin` and the account area keep the console and
  its navigation around the error.

## 2026-11-14 — /jobs results start on a phone's first screen

- **Folded secondary filters:** below `md`, work mode, job type, experience and salary sit behind
  a "More filters" toggle (`aria-expanded`, `aria-controls`) that says how many of them are on.
  Keyword and location stay visible. From `md` up the rail is unchanged. Before this, a 390px
  phone showed seven filter fields and no job until the user scrolled.
- The Suspense skeleton folds the same rows, so hydration does not shift the results.

## 2026-11-13 — Calm type system (phase 1 of the November audit)

- **Typefaces:** Newsreader (serif, weight 600) now carries editorial headlines and page `h1`/`h2`;
  Public Sans replaces Inter for body and UI text in both registers. Preloaded font bytes stay
  level with the old pair (85KB against 83KB), because Newsreader ships without its `opsz` axis.
- **Quieter hierarchy:** `.display` weight 800 to 600 and tracking -0.03em to -0.015em; the home
  headline is sentence case instead of all caps; eyebrow and caption tracking eased to 0.12em and
  0.1em; paragraphs use `text-wrap: pretty`, headings `text-wrap: balance`.
- **Console readability:** console body text rises from 13px to 14px, its headings stay in the
  body face, and `tabular-nums` aligns dates, counts and salaries down a column.
- The choice and the rejected pairings are recorded in `docs/DESIGN.md` (Lineage, Typography).

## 2026-10-15 — Flow & UI/UX completeness, consistency, reliability, and performance pass

- **Pre-hydration form values (`defaultValue` / `defaultChecked`):** `CompanySettingsForm`,
  `JobFormFields` (`EditJobForm` and `PostJobForm`), `ProfileForm`, `EmployerSetupForm`, and
  `ResumeBuilderForm` emit their saved values directly into the server HTML alongside `register()`,
  closing the live-verification finding where uncontrolled RHF inputs rendered blank until hydration.
- **Console register parity (`FormSheet`, `DirtyBar`, `ChatThreadSkeleton`, `ConsoleWidth`):**
  - Upgraded `ProfileForm`, `EmployerSetupForm`, and `ResumeBuilderForm` to `<FormSheet>` +
    `<SheetTitle>` + `<SheetGroups>` + `<SheetField>` + `<DirtyBar>` so every form matches its
    `<ConsoleSheetSkeleton />` fallback and carries a sticky save/discard bar with `beforeunload`
    protection.
  - Wired `<ChatThreadSkeleton />` into `/company/chats/[id]/loading.tsx` and
    `/jobseeker/chats/[id]/loading.tsx` (replacing `<ConsoleSheetSkeleton />` to eliminate layout
    shift when the thread streams in).
  - Standardised `<ConsoleWidth>` and `<ControlPanel actions>` across `/jobseeker/*`,
    `/company/chats`, `/employer-setup`, and `/account/*`.
  - Added `/company/notifications` and a `Notifications` module link in `/company` so employers can
    view and act on `NEW_APPLICANT`, `NEW_SUBSCRIBER`, `INVITATION_RESPONDED`, and moderation
    notifications.
  - Added `address`, `phone`, `contactPersonName`, and `contactPersonPosition` fields to
    `CompanySettingsForm` (and `address`/`phone` to `EmployerSetupForm`) so companies can populate
    the location field that `/companies` filters on.
- **Console `Notebook` ARIA integrity & validation tab switching:** all tab panels stay mounted in
  the DOM (`hidden` when inactive) so every tab button's `aria-controls` always resolves to a real
  element and background form fields keep their refs/values. When a validation error lands on an
  inactive tab (e.g. `Description` or `Requirements` on the job form), `Notebook` automatically
  switches to the first tab with `hasError`.
- **Job lifecycle & expired-job filtering:**
  - `EditJobForm` now passes `{ force: true }` to `archiveJob` inside `unwrap()` after confirmation
    so deleting a job with active applications commits and surfaces any error inline.
  - Added interactive `CLOSED` stage support to `JobStatusbar` and `updateJob` when editing a role.
  - Excluded expired jobs (`applicationDeadline < now`) from `getFeaturedJobs`, company profile open
    positions, the Postgres search fallback, and Algolia sync (`syncJobToAlgolia`).
- **Outreach, AI & API hardening:**
  - `addVirtualInternToChat` checks `assertPlan(user, 'PRO')` before creating an area and returns
    `ActionResult`; `shareJobWithJobseeker` and `addChatParticipant` verify company status.
  - `generateResume` enforces `MAX_ACTIVE_RESUMES` and schedules `runResumeParse` via `after()` so
    generated PDFs immediately compute their 1536-dim pgvector embedding.
  - `BioCoachPanel` reads any unsaved draft bio from `useProfileDraftStore` before falling back to
    the persisted `currentBio`.
  - Added `Cache-Control: private, no-store` to `/api/v1/applications` and `/api/v1/notifications`.
- **Contrast, focus retention, & token consistency:** fixed `ChatThread` own-message metadata
  contrast (`text-ink-fg/90` on `--ink` plum); converted `DirtyBar` and action buttons to
  focus-preserving `loading`/`aria-disabled` states; labelled header `<nav>` landmarks (`Main` /
  `Mobile`); aligned `global-error.tsx` and OpenGraph cards with the plum `--brand` token.
- **Testing & tooling:** renamed `vitest.config.ts` → `vitest.config.mts` with
  `import.meta.dirname` (eliminating Vite 8's native CJS warning); added unit suites for
  `saved-jobs.ts`, `saved-searches.ts`, and API routes (`applications`, `notifications`, `consent`,
  `uploads/sign`), raising coverage past 50% and ratcheting `vitest.config.mts` to `50/46/36/50`.

## 2026-10-11 — The company e2e specs run for the first time (and the harness catches up)

With the E2E company approved, the specs that had always self-skipped ran against production:
**101 passed, 6 failed** on the first full pass (0 skipped, previously 13). None of the six was a
product defect; the suite had simply been dead code for months:

- **`auth.setup.ts` waited for `window.Clerk` on `/`** — which stopped being true when clerk-js
  became on-demand (#82). CI never noticed (the setup self-skips without credentials). It signs in
  from `/sign-in` now.
- **Stale selectors from the console redesign:** the talent filters are dropdown menus, not links;
  an applicant's status is a stage stepper (back / advance / stage menu), not a `<select>`; the
  applicants link is found by `href`, not by position in the row.
- **Not idempotent:** the status test chose a status the fixture was often already in (no change
  event, so the mutation wait sat out the whole timeout). It steps whichever way is available.
- **Typing before hydration:** react-hook-form fills fields on hydration, so the saved value is not in
  the server HTML and text typed before it is overwritten or merged. The settings test now waits for
  the field to be populated. (The product behaviour is recorded in REMAINING_STEPS.md.)
- **Dev-instance handshake timing:** `expect` timeout 5 s → 15 s (a request after the 60 s session
  token lapses is a 307 to Clerk and back); the status test refreshes the session before clicking;
  `clerkSetup()` is retried (one dropped connection used to fail every authenticated spec).

## 2026-10-11 — Removed the legacy registration schema and its suite

`lib/auth/registration-schema.ts` (Mongo-era registration/login zod schemas) was imported by nothing
but `tests/unit/usecases-phase1-auth.test.ts`; sign-up and sign-in are Clerk's. Deleted both. Of that
suite's 29 cases only one exercised live code — `createCompanyProfile` rejecting a duplicate company
name — and it lives on in `create-company-profile.test.ts`; the rest asserted the deleted schema or
inline functions that proved only themselves. Coverage after: 47.1 % statements / 43.8 % branches /
34.4 % functions (up, because the removed tests covered a module nothing used), so the ratchet in
`vitest.config.ts` moves to 46 / 42 / 33 / 46.

## 2026-10-11 — Company form audit: the rest

Follow-up to the console fixes; the same defects the jobseeker forms had, in the forms the audit
could only read about until the E2E company was approved.

- **Company settings:** "About the company" is required by the schema (20+ characters) but was not
  marked — the first sign was an error after saving. Required marker, `aria-required`, and the
  20-character floor as a hint.
- **Employer setup** (the form that turns an account into a company): `noValidate` (the browser's
  `type=url` bubble ran first), required markers on name and description, the 20-character floor
  as a hint, the server error as `role="alert"`, and a busy state that keeps focus.
- **Delete account:** the failure message is `role="alert"`; the button stays disabled until the
  email matches (that is the gate) but its pending state no longer disables it under focus.
- **Report a job:** busy state keeps focus.
- Checked and left alone: the unlabeled, ring-less focus stop on the new-job form was the native
  date field, not a defect; the console search box's focus ring is on its container
  (`focus-within`), which the audit's per-element check cannot see.

## 2026-10-11 — Company console forms audited (after approving the E2E company)

The E2E company was approved (direct, scoped DB update — no audit-log entry or notification), so the
console forms could be audited live for the first time: `/company/jobs`, `/company/jobs/new`,
`/company/settings`. They were already ahead of the jobseeker forms (`noValidate`, `role="alert"`,
`aria-required`, hints, `autocomplete` on location/country/website, a sticky save bar, no overflow at
320 px, no sub-24 px targets). Fixed:

- **Two hand-rolled inputs were 13–14 px on phones** — the console search box and the command
  palette — so iOS Safari zoomed the page on focus and did not zoom back. 16 px on phones and touch
  pointers now, and `tests/unit/form-font-size.test.ts` fails on any raw text `<input>` with a small
  fixed size and no touch override.
- **Salary range** put Min, Max, currency and period in four columns inside a ~290 px column: Min and
  Max were ~47 px wide, too narrow for a six-figure number. Two rows now; numeric keypad on both.

## 2026-10-11 — Form UX: the findings that were left for the owner

- **Phone numbers** accept international numbers. The rule was `^\d{10}$` in four places, which
  rejected exactly what browsers autofill (`+256 743 535 678`). One rule now
  (`lib/validation/phone.ts`): optional `+`, 7–15 digits, spaces/dashes/parentheses allowed, stored
  normalised (`+256743535678`). Applied to the profile (client + server) and company profile. (The
  legacy `registration-schema.ts`, which still said ten digits, was deleted — see below.)
- **Skills picker** has a filter (62 flat checkboxes before) and a "n selected" status; filtered-out
  checkboxes are hidden, not removed, so selections survive and are still submitted. Enter in the
  filter no longer submits the profile.
- **Résumé builder dates** stay free text (parsed résumés produce "2021", "Jan 2022", "Present"), with
  a hint, `autocomplete="off"`, and the one check that holds for any spelling: an end year before the
  start year is an error (client and server).
- **Save profile** is no longer disabled until something changes — a disabled primary action gives no
  hint what to do and leaves the tab order.
- **`Button loading`** is `aria-disabled` + `aria-busy`, not `disabled`: a control that disables
  itself under a keyboard user's focus drops them out of the page mid-submit. Clicks, Enter/Space and
  implicit form submission are still swallowed while loading.
- Integer fields (years, salary) request a numeric keypad (`inputmode="numeric"`).

## 2026-10-11 — Form UX audit: findings and fixes

Audited every form and journey the E2E accounts can reach on the live site (66 controls on the
profile form alone), read-only, at 1280/390/320 px, with keyboard tabbing, 200 % zoom and WCAG 1.4.12
text spacing. **Already sound:** every control has a programmatic name (no placeholder-only), 60/60
tab stops have a visible focus ring, no horizontal overflow at 320 px or 200 % zoom, no clipped text
under 1.4.12 spacing, 16 px fields on phones, `autocomplete` tokens where personal data is collected,
drafts survive a reload (WCAG 3.3.7), the console forms already use `noValidate`/`role="alert"`.

Fixed (jobseeker forms had drifted behind the console's):

- **Native validation bubble preempted the form's own errors.** Profile: an invalid portfolio URL
  was blocked by the browser's unstyled, transient "Please enter a URL." — no inline text, no
  `aria-invalid`, nothing announced — and the schema's message never appeared. `noValidate` on the
  profile and apply forms; messages are inline with `role="alert"`, first problem focused.
- **`required` was a `*` in the label text** ("Bio *" reads as "Bio star") with nothing on the
  control. `Field` takes `required` → `aria-required` and a decorative marker.
- **Skills error** had no `role="alert"` and no association with the group; it now does.
- **Apply:** missing resume / consent are inline errors; server failure is `role="alert"`; the cover
  letter says how much is left near its 5,000 limit (it silently truncated paste); the external
  link announces "(opens in a new tab)"; and there is a breadcrumb back to the job.
- **"Withdraw"** was 59×20 px — under WCAG 2.5.8's 24 px floor on desktop and phones. Now ≥ 32 px.
- **/jobs filters** are a named `role="search"` landmark instead of an unnamed `<aside>`.

Not changed, for the owner: phone numbers must be exactly 10 digits everywhere (registration,
profile, company) — an international number (`+256 …`) cannot be entered; the résumé builder's dates
are free text ("Jan 2022"/"Present") with no format check; 62 skills are one flat checkbox list with
no search; the company console forms could not be audited live because the E2E company is pending
verification.

## 2026-10-11 — Legal pages state the real AI routing (Groq)

- `/legal/processors` lists Groq, with the tasks routed to it, and narrows the Gateway row to what
  still goes only there (match score, other features) plus the fallback. `/legal/ai` says the same in
  prose and notes that `AI_GATEWAY_ZDR` does not cover direct Groq calls.
- Both are driven by `lib/ai/groq-config.ts` — the module that routes the calls — so a page cannot
  claim Groq is used when it is not, or the reverse. Tested for each switch combination.
- Region comes from `NEXT_PUBLIC_REGION_GROQ` and reads "Not yet published" until set. No retention
  claim is made for Groq: a DPA and its terms are still an owner item (COMPLIANCE.md).

## 2026-10-10 — Performance pass: live results, and a mobile Lighthouse gate

Lighthouse 13.5 against the production URL, median of 3, before (after the #77 layout fixes) and
after #80–#82:

| Page (preset)             | Performance | Best Practices | SEO          | LCP             | TBT                | JS transferred | Unused JS   |
| ------------------------- | ----------- | -------------- | ------------ | --------------- | ------------------ | -------------- | ----------- |
| `/` (mobile)              | 32 → **76** | 77 → **100**   | 100          | 3.2 → 3.3 s     | 139 s → **0.43 s** | 655 → 193 KB   | 301 → 29 KB |
| `/jobs` (mobile)          | 50 → **72** | 77 → **100**   | 100          | 5.1 → **3.7 s** | 1.5 s → **0.38 s** | 653 → 209 KB   | 303 → 29 KB |
| `/legal/privacy` (mobile) | 49 → **76** | 77 → **100**   | 92 → **100** | 3.1 → 3.0 s     | 1.4 s → **0.49 s** | 637 → 193 KB   | 304 → 29 KB |
| `/jobs` (desktop)         | 81 → **91** | 77 → **100**   | 92 → **100** | 1.4 → 1.3 s     | 18 → 0 ms          | 281 → 209 KB   | 158 → 28 KB |

Third-party cookies 2 → 0 on every page. LCP on the static pages is mostly the development-instance
handshake redirect (TTFB), which only production Clerk keys remove.

- **`lighthouserc.mobile.js` + a second step in `lighthouse.yml`.** The gate had only ever run the
  desktop preset; mobile is how Core Web Vitals are scored. Warn-level, thresholds just beyond the
  numbers above, so a regression is visible on the PR without failing it.
- **`deploy-preview.yml` uploads with `--archive=tgz`.** The CLI deploy uploaded a few thousand files
  per run and hit the Hobby plan's 5,000-per-day cap (`api-upload-free`, "try again in 24 hours"),
  turning that check red on every PR for the rest of the day. Not yet verified: the quota had not
  reset when this was written.
- `responsive.spec.ts › jobs listing is server-rendered` asserts the links are _in the document_, not
  visible: React ships a streamed Suspense boundary in a `hidden` container that an inline script
  reveals, so with scripts off the listing is in the markup (what crawlers read) but not painted.

## 2026-10-10 — Groq: per-task model chains with fallback (opt-in)

- `lib/ai/groq.ts`: bio coach, résumé parse and JD skill extraction each get their own chain of Groq
  models (`gpt-oss-120b`/`gpt-oss-20b` → `qwen3.8-27b`) ending at the Gateway model they already used.
  `withFallback` moves to the next model when a call fails to start. Opt-in per task
  (`AI_PROVIDER_<TASK>=groq` or `AI_PROVIDER=groq`, plus `GROQ_API_KEY`); off by default because Groq
  is a separate processor.
- `llama-3.3-70b-versatile` is no longer in Groq's catalogue (404 `model_not_found`); defaults come
  from `GET /openai/v1/models`.
- Verified in the app: signed-in call to `/api/v1/ai/bio-coach` returned a streamed answer in 1.5 s
  with the first model deliberately dead — the log shows the fallback.

## 2026-10-10 — Performance: Clerk's browser SDK loads only where it is used

Every page used to load Clerk — one `<ClerkProvider>` wrapped the whole tree — including the legal
pages and the job board for visitors who were never going to sign in. Measured on the live site
(mobile preset), a signed-out visit to a static page spent **305 KB and eight requests** on it
(clerk.browser.js 87, framework 43, vendors 47, ui-common 119, two XHRs, the handshake), roughly
0.8–1.1 s of main-thread time at 4× CPU, and set **two third-party cookies** — which is what held
Best Practices at 77 — to render nothing: the header's links are server-rendered from `auth()`.

- **No provider around the tree.** `app/components/clerk-host.tsx` mounts the one provider on
  demand, when a `<ClerkSlot>` registers (`clerk-slot.tsx`); slots are portalled into it. A host
  with portals rather than a wrapper because a wrapper cannot appear later without remounting
  everything beneath it, and two `ClerkProvider`s are an error in `@clerk/clerk-react`. The runtime
  chunk sits behind an error boundary, so a failed chunk load costs the avatar menu, not the page.
- **Widgets are named, not imported** (`<ClerkSlot widget="userButton" />`, `widget="signIn"` with
  its props). A server component that imports a Clerk component puts that component's chunk — and
  `@clerk/clerk-react`, ~27 KB gzip — in the scripts of every page of its layout, whether or not the
  render reaches it. The first version of this change did exactly that and passed every test;
  only a look at the built chunks found it. Only `clerk-runtime.tsx` imports Clerk's components now.
- **What needs a slot:** the header's avatar menu (rendered only for a signed-in visitor — the
  server decides from the session cookie, desktop and mobile) and the sign-in / sign-up cards, which
  keep their skeleton until clerk-js is ready.
- **Server → client auth state.** `<AuthHint>` (rendered by the header island) carries `auth()`'s
  answer into a small store: the mobile menu's links and the save-search button read it instead of
  Clerk's `<SignedIn>`/`<SignedOut>`. It also replaces `DraftOwnerGuard`: drafts are reconciled
  against the server's `userId`, which has no "not loaded yet" ambiguity and arrives with the HTML
  rather than after a script.
- **Connection hint** to the Clerk frontend API moved from every page to the pages that load it
  (auth layout, signed-in header).
- **First-load JS** (gzip): `/legal/terms` 284.1 → 221.8 KB, `/jobs` 294.2 → 232.1,
  `/company/jobs/new` 322.7 → 260.6 — **360.2 → 221.8 KB (−38 %) on the lightest routes since the
  start of this pass**. Budgets lowered to match (default 396 → 285).
- **Two guards.** `tests/unit/clerk-boundary.test.ts` fails if a file outside a short allow-list
  imports the Clerk browser SDK (mutation-checked); `scripts/check-bundle-budget.ts` now also fails
  if the Clerk or Sentry SDK appears _by name_ in any route's first-load chunks, which is the check
  that would have caught the leak above. e2e: public pages load no clerk-js; `/sign-in` and
  `/sign-up` still do and show their cards; the signed-in header shows Dashboard and the avatar menu.

## 2026-10-10 — Performance: Sentry, the theme menu and the globe off the critical path

Measured with `next experimental-analyze` and the live site (Lighthouse 13.5, 3 runs per page).

- **First-load JS −21 %** on the lightest routes (360.2 → 284.1 KB gzip; `/jobs` 370.0 → 294.2;
  console form routes 390–403 → 315–327). Two modules were on every page and did nothing for most
  visits:
  - **Sentry browser SDK (~67 KB).** Imported statically by `instrumentation-client.ts` and both
    error boundaries — on a deployment with no DSN, where `init()` never runs. Everything now goes
    through `lib/observability/sentry-client.ts`: without `NEXT_PUBLIC_SENTRY_DSN` the dynamic
    import is unreachable and the SDK is not in the client build; with one it is its own chunk,
    started at idle after `load`. Errors thrown before it arrives are buffered and replayed into it;
    web vitals wait for it (`withSentry`) instead of loading it.
  - **Radix dropdown menu (~25 KB)** behind the header theme control. The trigger is a plain button
    with the same `aria-haspopup`/`aria-expanded` that is swapped for the Radix one — opening the
    menu as it mounts — on first activation; hover/focus start the fetch. The theme effect stays
    outside the lazy part.
- **Home page main thread.** Under a software rasteriser (headless Chrome — Lighthouse, PageSpeed
  Insights, Googlebot's renderer — and some VMs/remote desktops) the globe's every frame held the
  main thread for ~1 s: 149 s of main-thread time, 200 tasks over 100 ms, **TBT 139 s**, Lighthouse
  performance 32 on the live `/`. The globe now runs only when
  `getContext('webgl', { failIfMajorPerformanceCaveat: true })` succeeds and the renderer is not a
  software one; otherwise a static disc fills the same box. TBT was 139 s on the live site; a
  local production build of this change under the same headless Chrome measures 1.6 s.
- **Budgets lowered** to what the routes now measure (`scripts/check-bundle-budget.ts`).
- Tests: `sentry-client.test.ts` (7), theme control e2e (open → choose → persists across reload;
  keyboard open/Escape/focus return).

## 2026-10-10 — Performance: the first page of /jobs is rendered on the server

`/jobs` used to ship a filter form and an empty list: the results were fetched by the browser
after the JavaScript had downloaded and hydrated (HTML → JS → hydrate → `fetch` → render), so
they sat at the end of a waterfall under the LCP and were absent from the HTML crawlers read.

- The search moved out of `app/api/v1/jobs/search/route.ts` into `lib/search/jobs.ts`; the route is
  now only the transport (rate limit, validate, status codes) and the page runs the same code.
- `app/(marketing)/jobs/page.tsx` runs the first page inside its Suspense boundary and hands it to
  `useQuery` as `initialData`. The unfiltered page is a `'use cache'` entry tagged `jobs` (the tag
  publish/unpublish already invalidates), so a plain `/jobs` costs no search; filtered pages run
  live, behind the same rate limit as the API, with a 3 s budget. Anything that goes wrong
  (rate-limited, timeout, backend down, invalid parameters) renders the page without results and the
  client fetches them as before — never a worse first paint, never an error page.
- Only the fields a result card renders are serialised into the page, with the description cut to
  the 151 characters the card can show.
- Filter changes use `history.replaceState` instead of `router.replace`: a router navigation would
  re-run the server search for every change while the client query fetched the same page.
- Query keys use a canonical form of the search (`canonicalSearchString`), so `?q=a&sort=b` and
  `?sort=b&q=a` share a cache entry and the server's page is recognised for either spelling.
- `responsive.spec.ts › jobs listing is server-rendered` is now a plain assertion (it was a tracked
  `test.fail`).

## 2026-10-10 — Live responsive / UX / SEO verification pass

Measured against the production URL with Lighthouse 13.5 (mobile and desktop, 14 runs), the Vercel
CLI, and a new Playwright gate that loads every route at 11 viewports
(`tests/e2e/responsive.spec.ts`). The Lighthouse gate had only ever run the _desktop_ preset.

- **Layout shift.** The footer sat in view while `/jobs`, job pages and company pages streamed in,
  then was pushed a page down — CLS 0.41 on a throttled mobile run of a job page, up to 0.66 on
  `/jobs`. The loading shells now reserve the body with the house skeletons and keep the footer
  below the fold (`min-h-svh`).
- **iOS input zoom.** The shared form controls were 14 px, so iOS Safari zoomed the page on focus
  (and did not zoom back). `text-base sm:text-sm`: 16 px on phones, unchanged from `sm` up.
- **Crawler metadata.** Async metadata was streamed into `<body>` for every user agent outside
  Next's default bot list — Googlebot and the AI answer-engine crawlers (OAI-SearchBot,
  PerplexityBot, Claude-SearchBot) got `<title>` and the description ~34 KB deep. `htmlLimitedBots`
  now covers them. No `<link rel="canonical">` existed on any route; the root layout now emits a
  per-route canonical with the query string stripped.
- **Links in prose** relied on colour alone (WCAG 1.4.1) on the legal and about pages. `.prose-links`
  underlines them; the axe gate now scans those pages, which was a blind spot.
- **Globe** stops scheduling animation frames when scrolled off-screen or the tab is hidden (it
  previously kept waking the main thread ~60×/s for the rest of the visit).
- **Node engine pinned to `24.x`** — `>=24.0.0` would have let Vercel move production to Node 26
  the day it ships.
- **Save profile was throwing on production.** `app/actions/profile.ts` exported zod schemas from a
  `'use server'` file; Next 16.4 rejects that when the module loads in a production build, while
  `next build` passes. Found by the existing "edits the profile headline" flow, which had never run
  with credentials in CI. Schemas moved to `profile-schema.ts`; a unit test now scans every
  `'use server'` module.
- **AI match scoring and job embedding never ran.** `embedding::float8[]` is not a pgvector cast
  (only `real[]` is): SQLSTATE 42846, swallowed by each caller's try/catch, which is why the database
  held no embeddings at all. Fixed to `::real[]`; a unit test scans for the pattern.
- **CI.** Dependabot runs skip the secret-dependent preview deploy; runners pinned to
  `ubuntu-24.04` ahead of `ubuntu-latest` moving to 26 on 2026-10-19.
- **Not fixable from the repo:** the Clerk _development_ instance costs every first visit a
  four-hop redirect (1.9–2.5 s) and sets two third-party cookies (Best Practices 77) — see
  REMAINING_STEPS.md §0b.

## 2026-10-10 — Hardening pass (security, privacy, AI correctness, supply chain)

Driven by a full audit against current standards (OWASP Top 10:2025, OWASP LLM Top 10:2025, GDPR/ePrivacy,
EU AI Act + US state hiring-AI rules, Google JobPosting, bulk-sender email rules, GitHub Actions /
npm supply-chain guidance). See REMAINING_STEPS.md for the table of changes and the owner actions.

- **Security:** private résumé storage + authenticated download; URL host pinning (SSRF); `next` 16.4.0 and
  the dependency clean-up (production advisories 74 → 0 critical, 2 acknowledged high, 8 moderate); JSON-LD escaping; CSP `unsafe-eval` dev-only;
  fail-closed verification gates; rate limiter never off; health endpoint minimised; Clerk org
  membership no longer grants COMPANY.
- **Privacy:** explicit email opt-in + one-click unsubscribe; streamed GDPR export; file erasure; audit-log
  retention actually enforced; consent-gated Replay and view-beacon identifiers; drafts cleared on user
  change; honest legal pages (privacy, processors, AI use).
- **AI:** embedding width fixed and validated; canonical Gateway model slugs; provenance columns; prompt
  injection fencing; non-fabricating fallback parser; sweeps re-parse/re-embed/re-score.
- **Product:** pay period + country on postings and correct JobPosting markup; annualised salary search;
  candidate-owned WITHDRAWN; recruiter-facing labels in emails.
- **Trust & safety:** report-a-job flow + admin moderation queue; PII-aware log redaction.
- **Platform:** proxy.ts, OG routes off the edge runtime, Server Action body limit, CI hardening, Dependabot.

## 2026-08-26 — Odoo-enterprise console: flows + design register

The first two design passes applied one visual language to the whole product.
That serves the public funnel and fights the back office, where the job is
scanning and mutating records. This pass gives the authenticated surfaces
(`/company`, `/jobseeker`, `/admin`, onboarding, account tools) their own
register and, more importantly, Odoo's structural vocabulary. The public funnel
keeps the editorial language, retuned to the shared palette.

**Token layer** — `.o-console` re-declares the _same_ semantic token names with
enterprise values (13px base, 4px corners, hairline borders, plum ink, opaque
sticky chrome), so `Card`/`Badge`/`Input`/`Select`/`Button` re-skin inside it
with zero call-site changes. Radii moved to raw `--r-*` vars _referenced_ from
`@theme inline` — an inline literal bakes into the emitted utility and no scope
class can override it, which is why `rounded-card` can now mean 16px on
marketing and 4px in the console. `--brand` retuned from indigo to the Odoo plum
family (7.23:1 on `--surface`). Every console fg/bg pair contrast-checked before
landing; tightest is `--fg-subtle` on `--canvas` at 4.78:1.

**New primitives** (`app/components/console/`) — `ConsoleShell`/`ConsoleNav`,
`ControlPanel`/`Breadcrumb`/`RecordPager`/`ViewSwitcher`, `ListView`/`Pager`,
`KanbanBoard`/`KanbanColumn`/`KanbanCard`, `FormSheet`/`SheetGroups`/`SheetField`,
`Notebook`, `Statusbar`, `SearchBox`/`FacetChips`, `FilterMenu`, `DirtyBar`, and
console-shaped skeletons. URL state for every list is parsed/built by
`lib/ui/list-params.ts` (18 unit tests).

**Flow fixes** — these are the substantive part; the restyle is the vehicle:

- **Navigational dead ends.** Opening a job's applicants or edit form had no way
  to reach the next job — every drill-down needed a round trip through the list.
  Both now carry a breadcrumb (with working ancestor links) and a record pager
  (`4 / 12`, prev/next) that preserves the board's own sort across a hop.
- **Unbounded and silently-truncated queries.** `/company/jobs` fetched _every_
  post the company had ever created and rendered them on one page, with no sort
  and no paging. It now sorts in Postgres over an allow-listed key set and pages
  20 at a time. `/jobseeker/applications` capped at 50 with nothing on screen
  admitting rows existed past it — the cap is now a shared constant used by both
  the page and `/api/v1/applications`, and the UI states "50 of 137" when it
  bites. Same for the talent directory (60) and the jobs kanban (200).
- **"Post a job" was a nav item, not an action.** It sat in the section menu,
  which is what forced pill-nav's longest-prefix hack so `/company/jobs/new`
  wouldn't light "Jobs". It is now a `New` button on the list it creates into.
- **Filters you could not read or clear.** The talent directory expressed its
  query as two rows of five toggle pills; the applicants board hid sort and
  "show closed" inside the board body. Both are now control-panel menus plus
  removable facet chips with a "Clear all".
- **Advancing an applicant took three interactions.** A `<select>` of all eight
  statuses in every card, to express "move forward by one". Now one click, with a
  dropdown for skips and rejection (still confirm-gated — it emails, with no undo).
- **Forms were multi-screen single columns with no save in reach and no dirty
  signal.** The job, company-settings forms became sheets: two columns of
  label:value rows, long-form blocks behind notebook tabs, and a sticky
  `DirtyBar` with discard and a `beforeunload` guard. These forms already
  persisted drafts to `localStorage` — silently, which is worse than not
  persisting, since the user had no idea there was pending work.
- **The publish checkbox became the statusbar.** "Published (uncheck to move to
  draft)" is now the stage pipeline; only Draft/Published are clickable because
  `publish` is a boolean the action maps to exactly those two states, and any
  other persisted status renders as a read-only stage rather than implying the
  form can set it.
- **Kanban columns said only how many.** They now carry an aggregate (avg match)
  and a progress bar segmented by match strength, so "9 shortlisted" also tells
  you whether they are any good.

**Removed** — `PillNav`, `JobseekerPillNav`, `ShellSkeleton`, `SkeletonPillNav`,
and the applicants board's `useSearchParams()` dependency (its state is read on
the server now, so the inline `<Suspense>` that existed only to satisfy it went
too). Console pages no longer render the editorial footer, hidden via `:has()`
rather than a route check — the root layout can't read the pathname without
collapsing every route's PPR shell.

**Gotcha worth remembering** — lucide icons cannot be passed from a server
layout to `ConsoleNav`: a component is a function, and that fails the build with
"Functions cannot be passed directly to Client Components". Icons are string
names into a local map, matching what `lib/ui/commands.ts` already did for the
command palette. It only surfaced on `/admin`, which prerenders further than the
dynamic `/company/*` routes.

Verification: typecheck clean, lint 0 errors (7 pre-existing warnings), 265 unit
tests + 18 new `list-params` tests green, production build 58/58 pages with every
console route still partial-prerendering (`◐`). New e2e guard:
`tests/e2e/console-design.spec.ts`.

## 2026-07-31 — Phase 4 audit: remaining items closed out

Fixed every item the flow-completeness audit below had left tracked in
[REMAINING_STEPS.md](./REMAINING_STEPS.md) (that doc's "Week 12" section has
the full per-item detail; this is the short version):

- **Withdraw application** — new `withdrawApplication` server action, mutation
  hook, and a confirm-gated button on the applications list. The status was
  fully modeled but had no writer anywhere.
- **Resume parse failure UX** — `Resume` gained `parseFailedAt`/`parseError`
  columns; the algolia-reconcile cron now writes them once a resume's retry
  count hits the cap, and the resumes page shows a real "couldn't parse"
  state with recovery guidance instead of "Processing…" forever. This is the
  one item here that touched the database directly — see the migration's own
  header comment for why it was hand-authored and applied via `migrate
deploy` rather than `migrate dev` (a pre-existing, already-documented
  shadow-database drift issue on an unrelated older migration made `migrate
dev` unsafe to run in this environment).
- **PlanTier gating** — `assertPlan` added to the three actions
  (`inviteJobseeker`, `openJobChatArea`, `openVirtualInternChatArea`) the
  schema's own comment named as gated but weren't. No live behavior change
  while every account defaults to PRO.
- **Remaining bare-form mutations** — chat-area creation, adding a chat
  participant, and invite/share/add-to-VI-chat all converted from inert
  `<form action>` elements to client components with toast + pending state.
- **Draft persistence** — added to the post-job, profile, employer-setup, and
  company-settings forms, mirroring the existing apply-draft pattern.
- **Skeleton shape mismatches** — dedicated loading states for all 10 routes
  the audit flagged as falling back to a generic, wrong-shaped skeleton.
- **Applicants board sort/filter** — now URL-synced instead of resetting on
  back/forward.
- **Sign-in/sign-up blank flash** — replaced with a real skeleton.

Verification: typecheck, lint, and the full unit suite (247 tests) all clean;
production build 58/58 pages.

## 2026-07-31 — Phase 4: flow completeness audit

Four flows walked end-to-end against a 7-point checklist (every mutation
toasts, every empty list offers a next step, every destructive action
confirms, every form surfaces server errors, loading skeletons match the real
shape, back/forward preserves state, `aria-current` on every nav link):

1. Jobseeker core loop — sign-up → onboarding → profile → search → JD → apply → tracking
2. Resume — upload/builder → parse → match score
3. Company/hiring — employer-setup → post job → applicants board → chat
4. Subscribe → invitation → accept → chat, plus GDPR export/delete and notifications

~110 findings. What follows is fixed work; structural gaps and lower-priority
polish items not yet fixed are tracked in
[REMAINING_STEPS.md](./REMAINING_STEPS.md) under "Week 12 — Phase 4
UX-completeness audit" rather than silently dropped.

### Real bugs fixed

- **Account deletion redirected to a route that doesn't exist.** `deleteMyAccount`
  (`app/actions/account.ts`) redirected to `/sign-out?reason=deleted` — no such
  route, no consumer of `reason` anywhere in the codebase. A user completing the
  single most sensitive action in the app landed on a 404, which reads as
  failure, not success. Now redirects to `/`.
- **Applicant notes silently vanished on save failure.** `applicants-board.tsx`'s
  `saveNote` catch block reset UI state to idle with no error shown at all —
  not even a `console.error`. Now toasts the failure.
- **No confirmation before rejecting an applicant.** Changing status to
  `REJECTED` emails the applicant with no undo, same severity class as every
  other confirmed destructive action in the app, but had none. Now gates on
  `window.confirm`, matching the established pattern (job delete, resume
  delete, account deletion).
- **Accepting an invitation while onboarding was incomplete silently dropped
  the accept.** `respondToInvitation` redirected to `/onboarding` before
  updating the invitation's status when the seeker had no profile yet — the
  "Accept" click had zero effect, and the invitation stayed `PENDING` forever
  with no way back to it. Now carries the invitation id through onboarding
  (`?invitationId=`) and resumes the accept once the profile exists
  (`app/actions/onboarding.ts`, `app/actions/invitations.ts`,
  `onboarding/page.tsx`). Covered by new cases in `tests/unit/onboarding.test.ts`.
- **Company users could view jobseeker notifications.** `/jobseeker/notifications`
  called `requireUser()` instead of `requireRole('JOB_SEEKER')` — the sole
  exception among 9 sibling jobseeker routes. Fixed to match.
- **Match-score badge color was inconsistent across three surfaces.** A 60%
  match rendered amber on the JD page (`match-badge.tsx`'s own hand-rolled
  3-tier logic), gray on the applications list, and gray on the matches page —
  both of the latter used a 2-tier check instead of the shared `matchTone()`
  helper `lib/ui/status.ts` exists specifically to prevent this drift. All
  three now call `matchTone()`; `match-badge.tsx` also switched from a
  hand-rolled `<span>` to the shared `Badge` component.
- **The apply page flashed blank before showing the form.** A correctly-shaped
  skeleton already existed (`apply/loading.tsx`) but the route's inner
  `Suspense` used `fallback={null}` — the outer route-segment skeleton resolves
  almost instantly, so the real latency window (auth + 3 queries) rendered a
  blank page. Now reuses the same skeleton component.

### Toast wiring added

Extended the app's existing `toast.success`/`toast.error` pattern (already
correct in `resume-manager.tsx`, `applicants-board.tsx`'s status change) to
mutations that only had local `saved`/`error` state or no feedback at all:
profile save, resume-builder save + PDF generate, employer-setup, post-job,
edit-job save + delete, company-settings save + logo upload, account export,
account delete (failure only — success redirects server-side), and the
notifications mark-as-read mutation (failure only — deliberately no success
toast on a high-frequency, low-stakes action).

### Subscribe/unsubscribe and invitation actions converted to client components

`subscribe-button.tsx` and the invitation accept/decline/unsubscribe controls
on `/jobseeker/subscriptions` were plain `<form action>` Server Actions with
no client JS reachable — no toast, no confirm, and errors (e.g. "Daily
invitation limit reached") fell through to the full-page error boundary
instead of surfacing to the user. Split into a server component (data
fetching) plus a small client component (`subscribe-toggle.tsx`,
`invitation-actions.tsx`, `unsubscribe-button.tsx`) with `useTransition` +
toast +, for unsubscribe, a confirm gate — matching the pattern already
established elsewhere in the app.

### Unread-notification badge

Two independent audit passes flagged the same gap: `useNotifications()` already
polls every 30s and exposes `readAt` per item, but nothing surfaced an unread
count anywhere in the nav. `PillNav` now accepts an optional, purely
presentational `badgeCounts` prop (keyed by href) so it stays generic — the
live count is fetched by a new `JobseekerPillNav` client wrapper specific to
the jobseeker shell, so company's shell (no notifications page) is unaffected.

### Smaller fixes

- `notifications-list.tsx`'s empty state ("You're all caught up") now has a
  recovery action (Browse jobs), and surfaces a visible notice if the
  background poll is failing instead of silently going stale.
- `company/jobseekers/page.tsx`'s filter tabs now set `aria-current` (the
  generic `"true"` token, not `"page"` — these toggle a filtered view of the
  same page, not navigate to a different one).

### Verification

`bun run typecheck && bun run lint && bun run test && bun run build` all
clean; 242/242 unit tests (3 new, covering the invitation-resume-through-
onboarding fix). Deployed to production via `vercel deploy --prod` and
spot-checked live.
