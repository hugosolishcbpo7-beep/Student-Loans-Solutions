/**
 * MCA Financing Academy — courses, lessons, progress, quizzes and examinations (graded on the server; answer keys never
 * leave the server), and certificates with public verification by serial number.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import { ah, AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withTenant, withPlatform, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { sha256 } from '../sentinel/crypto.js';
import { bus } from '../events/bus.js';
import { rateLimit } from '../auth/ratelimit.js';

export const academyRouter = Router();
academyRouter.use('/academy', requireTenant);
const P = (req: Request) => req.principal!;

const question = z.object({ id: z.string().min(1).max(40), prompt: z.string().min(3).max(1000), options: z.array(z.string().min(1).max(300)).min(2).max(8), answer: z.number().int().min(0) })
  .refine((q) => q.answer < q.options.length, 'answer must index an option');

// ═════════ Instructor ═════════
academyRouter.get('/academy/courses', requirePerm('academy.manage'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT c.*, b.name business_name, (SELECT count(*)::int FROM lessons l WHERE l.course_id = c.id) lessons,
            (SELECT count(*)::int FROM assessments a WHERE a.course_id = c.id) assessments,
            (SELECT count(*)::int FROM enrollments e WHERE e.course_id = c.id) enrolled,
            (SELECT count(*)::int FROM enrollments e WHERE e.course_id = c.id AND e.status = 'completed') completed
       FROM courses c LEFT JOIN businesses b ON b.id = c.business_id ORDER BY c.created_at DESC`)).rows));
}));
academyRouter.post('/academy/courses', requirePerm('academy.manage'), ah(async (req, res) => {
  const b = z.object({ title: z.string().min(3).max(160), description: z.string().max(4000).optional(), business_id: z.string().uuid().optional(), certificate_title: z.string().max(160).optional() }).parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const c = (await db.query(`INSERT INTO courses (tenant_id, business_id, title, description, certificate_title, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [p.tenantId, b.business_id ?? null, b.title, b.description ?? null, b.certificate_title ?? b.title, p.userId])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'academy.course.created', targetType: 'course', targetId: c.id });
    return c;
  }));
}));
academyRouter.get('/academy/courses/:id', requirePerm('academy.manage'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const c = (await db.query(`SELECT * FROM courses WHERE id = $1`, [req.params.id])).rows[0];
    if (!c) throw notFound('Course not found');
    return {
      course: c, lessons: (await db.query(`SELECT * FROM lessons WHERE course_id = $1 ORDER BY position`, [c.id])).rows,
      assessments: (await db.query(`SELECT * FROM assessments WHERE course_id = $1 ORDER BY kind DESC, title`, [c.id])).rows,
      roster: (await db.query(`SELECT e.id, e.status, e.enrolled_at, e.completed_at, u.display_name, u.email,
          (SELECT count(*)::int FROM lesson_progress lp WHERE lp.enrollment_id = e.id AND lp.completed_at IS NOT NULL) lessons_done,
          (SELECT max(score) FROM assessment_attempts a JOIN assessments s ON s.id = a.assessment_id WHERE a.enrollment_id = e.id AND s.kind = 'exam') best_exam,
          (SELECT serial FROM certificates ct WHERE ct.enrollment_id = e.id) certificate
        FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.course_id = $1 ORDER BY e.enrolled_at`, [c.id])).rows,
    };
  }));
}));
academyRouter.post('/academy/courses/:id/lessons', requirePerm('academy.manage'), ah(async (req, res) => {
  const b = z.object({ title: z.string().min(2).max(160), body: z.string().min(1).max(50000), min_seconds: z.number().int().min(0).max(7200).default(0) }).parse(req.body);
  res.status(201).json(await withTenant(P(req).tenantId!, async (db) => {
    const c = (await db.query(`SELECT id FROM courses WHERE id = $1`, [req.params.id])).rows[0];
    if (!c) throw notFound('Course not found');
    const pos = (await db.query(`SELECT coalesce(max(position),0)+1 n FROM lessons WHERE course_id = $1`, [c.id])).rows[0].n;
    return (await db.query(`INSERT INTO lessons (tenant_id, course_id, position, title, body, min_seconds) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [P(req).tenantId, c.id, pos, b.title, b.body, b.min_seconds])).rows[0];
  }));
}));
academyRouter.post('/academy/courses/:id/assessments', requirePerm('academy.manage'), ah(async (req, res) => {
  const b = z.object({ title: z.string().min(2).max(160), kind: z.enum(['quiz', 'exam']), passing_score: z.number().int().min(1).max(100).default(80), max_attempts: z.number().int().min(1).max(20).default(3),
    time_limit_minutes: z.number().int().min(1).max(600).optional(), questions: z.array(question).min(1).max(200) }).parse(req.body);
  if (new Set(b.questions.map((q) => q.id)).size !== b.questions.length) throw badRequest('Question ids must be unique');
  res.status(201).json(await withTenant(P(req).tenantId!, async (db) => {
    if (b.kind === 'exam' && (await db.query(`SELECT 1 FROM assessments WHERE course_id = $1 AND kind = 'exam'`, [req.params.id])).rowCount) throw new AppError(409, 'exam_exists', 'A course has one final examination');
    return (await db.query(`INSERT INTO assessments (tenant_id, course_id, title, kind, passing_score, max_attempts, time_limit_minutes, questions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [P(req).tenantId, req.params.id, b.title, b.kind, b.passing_score, b.max_attempts, b.time_limit_minutes ?? null, JSON.stringify(b.questions)])).rows[0];
  }));
}));
academyRouter.post('/academy/courses/:id/publish', requirePerm('academy.manage'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const n = (await db.query(`SELECT (SELECT count(*) FROM lessons WHERE course_id = $1)::int l, (SELECT count(*) FROM assessments WHERE course_id = $1 AND kind = 'exam')::int e`, [req.params.id])).rows[0];
    if (!n.l || !n.e) throw new AppError(422, 'incomplete_course', 'A course needs at least one lesson and a final examination before publishing');
    const c = (await db.query(`UPDATE courses SET status = 'published' WHERE id = $1 RETURNING *`, [req.params.id])).rows[0];
    await audit(db, { tenantId: P(req).tenantId, actorType: 'user', actorId: P(req).userId, action: 'academy.course.published', targetType: 'course', targetId: c.id });
    return c;
  }));
}));
academyRouter.post('/academy/courses/:id/enroll', requirePerm('academy.manage'), ah(async (req, res) => {
  const b = z.object({ user_ids: z.array(z.string().uuid()).min(1).max(500) }).parse(req.body);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const c = (await db.query(`SELECT status FROM courses WHERE id = $1`, [req.params.id])).rows[0];
    if (!c) throw notFound('Course not found');
    if (c.status !== 'published') throw new AppError(409, 'not_published', 'Publish the course before enrolling learners');
    let n = 0;
    for (const u of b.user_ids) {
      if (!(await db.query(`SELECT 1 FROM users WHERE id = $1`, [u])).rowCount) throw badRequest(`User ${u} is not in this tenant`);
      n += (await db.query(`INSERT INTO enrollments (tenant_id, course_id, user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [P(req).tenantId, req.params.id, u])).rowCount ?? 0;
    }
    return { enrolled: n };
  }));
}));

// ═════════ Learner ═════════
async function myEnrollment(db: Db, userId: string, courseId: string) {
  const e = (await db.query(`SELECT * FROM enrollments WHERE course_id = $1 AND user_id = $2 AND status <> 'withdrawn'`, [courseId, userId])).rows[0];
  if (!e) throw forbidden('You are not enrolled in this course');
  return e;
}
academyRouter.get('/academy/my', requirePerm('academy.learn'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT e.id enrollment_id, e.status, e.completed_at, c.id course_id, c.title, c.description,
            (SELECT count(*)::int FROM lessons l WHERE l.course_id = c.id) lessons,
            (SELECT count(*)::int FROM lesson_progress lp WHERE lp.enrollment_id = e.id AND lp.completed_at IS NOT NULL) lessons_done,
            (SELECT serial FROM certificates ct WHERE ct.enrollment_id = e.id) certificate_serial
       FROM enrollments e JOIN courses c ON c.id = e.course_id WHERE e.user_id = $1 AND c.status = 'published' ORDER BY e.enrolled_at`, [P(req).userId])).rows));
}));
academyRouter.get('/academy/my/courses/:id', requirePerm('academy.learn'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const e = await myEnrollment(db, P(req).userId, req.params.id);
    const course = (await db.query(`SELECT id, title, description, certificate_title FROM courses WHERE id = $1`, [req.params.id])).rows[0];
    const lessons = (await db.query(`SELECT l.id, l.position, l.title, l.min_seconds, lp.opened_at, lp.completed_at FROM lessons l LEFT JOIN lesson_progress lp ON lp.lesson_id = l.id AND lp.enrollment_id = $2 WHERE l.course_id = $1 ORDER BY l.position`, [req.params.id, e.id])).rows;
    const assessments = (await db.query(`SELECT a.id, a.title, a.kind, a.passing_score, a.max_attempts, a.time_limit_minutes, jsonb_array_length(a.questions) questions,
        (SELECT count(*)::int FROM assessment_attempts t WHERE t.assessment_id = a.id AND t.enrollment_id = $2 AND t.submitted_at IS NOT NULL) attempts_used,
        (SELECT max(score) FROM assessment_attempts t WHERE t.assessment_id = a.id AND t.enrollment_id = $2) best_score,
        (SELECT bool_or(passed) FROM assessment_attempts t WHERE t.assessment_id = a.id AND t.enrollment_id = $2) passed
       FROM assessments a WHERE a.course_id = $1 ORDER BY a.kind DESC`, [req.params.id, e.id])).rows;
    const cert = (await db.query(`SELECT serial, issued_at, score FROM certificates WHERE enrollment_id = $1`, [e.id])).rows[0] ?? null;
    return { enrollment: e, course, lessons, assessments, certificate: cert };
  }));
}));
academyRouter.get('/academy/my/lessons/:id', requirePerm('academy.learn'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const l = (await db.query(`SELECT * FROM lessons WHERE id = $1`, [req.params.id])).rows[0];
    if (!l) throw notFound('Lesson not found');
    const e = await myEnrollment(db, P(req).userId, l.course_id);
    await db.query(`INSERT INTO lesson_progress (enrollment_id, lesson_id, tenant_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [e.id, l.id, P(req).tenantId]);
    return l;
  }));
}));
academyRouter.post('/academy/my/lessons/:id/complete', requirePerm('academy.learn'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const l = (await db.query(`SELECT * FROM lessons WHERE id = $1`, [req.params.id])).rows[0];
    if (!l) throw notFound('Lesson not found');
    const e = await myEnrollment(db, P(req).userId, l.course_id);
    const lp = (await db.query(`SELECT * FROM lesson_progress WHERE enrollment_id = $1 AND lesson_id = $2`, [e.id, l.id])).rows[0];
    if (!lp) throw new AppError(409, 'not_opened', 'Open the lesson first');
    const elapsed = (Date.now() - new Date(lp.opened_at).getTime()) / 1000;
    if (elapsed < l.min_seconds) throw new AppError(409, 'too_fast', `This lesson requires at least ${l.min_seconds}s of study (${Math.floor(elapsed)}s so far)`);
    await db.query(`UPDATE lesson_progress SET completed_at = coalesce(completed_at, now()) WHERE enrollment_id = $1 AND lesson_id = $2`, [e.id, l.id]);
    return { ok: true };
  }));
}));
academyRouter.post('/academy/my/assessments/:id/attempts', requirePerm('academy.learn'), ah(async (req, res) => {
  res.status(201).json(await withTenant(P(req).tenantId!, async (db) => {
    const a = (await db.query(`SELECT * FROM assessments WHERE id = $1`, [req.params.id])).rows[0];
    if (!a) throw notFound('Assessment not found');
    const e = await myEnrollment(db, P(req).userId, a.course_id);
    if (e.status === 'completed' && a.kind === 'exam') throw new AppError(409, 'already_certified', 'Course already completed');
    const used = (await db.query(`SELECT count(*)::int n FROM assessment_attempts WHERE assessment_id = $1 AND enrollment_id = $2`, [a.id, e.id])).rows[0].n;
    if (used >= a.max_attempts) throw new AppError(409, 'no_attempts_left', `All ${a.max_attempts} attempts used`);
    if (a.kind === 'exam') {
      const pending = (await db.query(`SELECT count(*)::int n FROM lessons l LEFT JOIN lesson_progress lp ON lp.lesson_id = l.id AND lp.enrollment_id = $2 WHERE l.course_id = $1 AND lp.completed_at IS NULL`, [a.course_id, e.id])).rows[0].n;
      if (pending) throw new AppError(409, 'lessons_incomplete', `Complete all lessons before the examination (${pending} remaining)`);
    }
    const t = (await db.query(`INSERT INTO assessment_attempts (tenant_id, assessment_id, enrollment_id) VALUES ($1,$2,$3) RETURNING id, started_at`, [P(req).tenantId, a.id, e.id])).rows[0];
    // Questions WITHOUT answers; option order is kept so the server can grade by index.
    return { attempt_id: t.id, started_at: t.started_at, time_limit_minutes: a.time_limit_minutes, questions: a.questions.map((q: any) => ({ id: q.id, prompt: q.prompt, options: q.options })) };
  }));
}));
academyRouter.post('/academy/my/attempts/:id/submit', requirePerm('academy.learn'), ah(async (req, res) => {
  const b = z.object({ answers: z.record(z.string(), z.number().int().min(0)) }).parse(req.body);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const t = (await db.query(`SELECT t.*, e.user_id, e.id eid FROM assessment_attempts t JOIN enrollments e ON e.id = t.enrollment_id WHERE t.id = $1 FOR UPDATE OF t`, [req.params.id])).rows[0];
    if (!t || t.user_id !== P(req).userId) throw notFound('Attempt not found');
    if (t.submitted_at) throw new AppError(409, 'already_submitted', 'Attempt already submitted');
    const a = (await db.query(`SELECT * FROM assessments WHERE id = $1`, [t.assessment_id])).rows[0];
    const expired = a.time_limit_minutes && Date.now() - new Date(t.started_at).getTime() > (a.time_limit_minutes * 60 + 30) * 1000;
    const correct = expired ? 0 : a.questions.filter((q: any) => b.answers[q.id] === q.answer).length;
    const score = Math.round((correct / a.questions.length) * 100);
    const passed = !expired && score >= a.passing_score;
    await db.query(`UPDATE assessment_attempts SET submitted_at = now(), answers = $2, score = $3, passed = $4 WHERE id = $1`, [t.id, JSON.stringify(b.answers), score, passed]);
    let certificate = null;
    if (passed && a.kind === 'exam') certificate = await issueCertificate(db, P(req).tenantId!, t.eid, score);
    await audit(db, { tenantId: P(req).tenantId, actorType: 'user', actorId: P(req).userId, action: `academy.${a.kind}.submitted`, targetType: 'assessment', targetId: a.id, detail: { score, passed, expired: !!expired } });
    return { score, passed, correct, total: a.questions.length, expired: !!expired, certificate };
  }));
}));

async function issueCertificate(db: Db, tenantId: string, enrollmentId: string, score: number) {
  const e = (await db.query(`SELECT e.*, u.display_name, c.title, c.certificate_title FROM enrollments e JOIN users u ON u.id = e.user_id JOIN courses c ON c.id = e.course_id WHERE e.id = $1`, [enrollmentId])).rows[0];
  const existing = (await db.query(`SELECT serial, issued_at FROM certificates WHERE enrollment_id = $1`, [enrollmentId])).rows[0];
  if (existing) return existing;
  const serial = `MCA-${new Date().getUTCFullYear()}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const issued = new Date().toISOString();
  const hash = sha256(JSON.stringify({ serial, recipient: e.display_name, course: e.certificate_title ?? e.title, score, issued }));
  await db.query(`INSERT INTO certificates (tenant_id, enrollment_id, serial, recipient_name, course_title, score, issued_at, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [tenantId, enrollmentId, serial, e.display_name, e.certificate_title ?? e.title, score, issued, hash]);
  await db.query(`UPDATE enrollments SET status = 'completed', completed_at = now() WHERE id = $1`, [enrollmentId]);
  await audit(db, { tenantId, actorType: 'system', actorId: 'academy', action: 'academy.certificate.issued', targetType: 'certificate', targetId: serial });
  bus.publish({ tenantId, type: 'academy.certificate', payload: { course: e.title } });
  return { serial, issued_at: issued };
}

// ═════════ Public certificate verification ═════════
export const certificateRouter = Router();
certificateRouter.use(rateLimit({ windowMs: 60_000, max: 30 }));
certificateRouter.get('/:serial', ah(async (req, res) => {
  const serial = z.string().regex(/^MCA-\d{4}-[0-9A-F]{10}$/).parse(req.params.serial);
  const c = await withPlatform(async (db) => (await db.query(`SELECT serial, recipient_name, course_title, score, issued_at, sha256 FROM certificates WHERE serial = $1`, [serial])).rows[0]);
  if (!c) throw notFound('No certificate with this serial');
  const valid = sha256(JSON.stringify({ serial: c.serial, recipient: c.recipient_name, course: c.course_title, score: c.score, issued: new Date(c.issued_at).toISOString() })) === c.sha256;
  res.json({ ...c, valid });
}));
