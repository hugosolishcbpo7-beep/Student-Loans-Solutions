# Operations modules

**Workforce Assurance** (`/workforce`) — employees linked to logins; weekly schedule; shifts cannot overlap for one employee
(PostgreSQL exclusion constraint) and must fit stated availability unless a supervisor explicitly overrides; attendance is
derived from real clock-ins (on time within 5 min grace, late, absent, not clocked in); supervisor time corrections are
audited; QA scorecards use a transparent weighted average and are acknowledged by the agent.

**BPO Operations** (`/bpo`) — clients, campaigns, queues with SLA minutes, work items. *Pull next* (`FOR UPDATE SKIP LOCKED`)
requires the agent to be clocked in and hands out priority 1 (most urgent) first; two agents never receive the same item.
Resolution requires a disposition; the state machine is enforced. Client reports (open, escalated, breached, SLA %, average
resolution, QA) are computed from stored data. BPO-client users see only their own client.

**MCA Financing Academy** (`/academy`) — instructors build courses, lessons (minimum study time), quizzes and one final exam;
publishing needs at least one lesson and the exam. Learners never receive answer keys; exams are gated on finishing lessons,
graded on the server, attempt- and time-limited. Passing issues a certificate (`MCA-YYYY-…`, sha256) verifiable publicly at
`/verify/<serial>`. The seeded "MCA Financing Fundamentals" course is starter content to be reviewed before real use.

**Portals** — *Customer portal*: staff invite a CRM lead (one-time 72 h activation link; e-mail delivery is held in the local
outbox), the client sets a strong password and can review/sign their own agreements, download signed copies, upload
PDF/PNG/JPEG (content-type verified, encrypted) and exchange secure messages (each creates a staff task). *Employee portal*
(`/my`): shifts, clock in/out, work queue, QA acknowledgement, tasks and courses. *BPO-client* and *student-only* users get
their own restricted shells; server-side `externalGuard` blocks every other API.

**Applications & Cases** (`/cases`) — application forms per business (seeded: Student Loan Application for Student Loans
Solutions, MCA Financing Application for MCA Financing — separate from MCA Debt Resolution; administrators add more under
*Manage application forms*). Drafts validate field types; submission requires every required field; workflow
draft → submitted → in review ↔ documents needed, withdraw (reason required), close. Approve/decline only through a four-eyes
request decided in **Approvals** by someone with `cases.decide` who is not the requester. Supporting documents are verified by
content and encrypted. Every change is recorded in an append-only history. Customers see their own applications (status
timeline, uploads) in the portal; staff notes and decision reasoning are not shown to them.

**Time zone** — dashboard days are business days in `REPORTING_TIMEZONE` (default `America/Los_Angeles`).
