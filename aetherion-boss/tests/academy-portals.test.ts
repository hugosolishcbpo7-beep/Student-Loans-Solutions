import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { getCtx, makeUser, lastOutboxBody } from './helpers.js';
import { withPlatform } from '../server/src/db/pool.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
let admin: any;
beforeAll(async () => { ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent; });

describe('MCA Financing Academy', () => {
  let course: any; let learner: any; let learnerId: string; let exam: any; let quiz: any;
  const Q = [{ id: 'a', prompt: 'One plus one?', options: ['1', '2', '3'], answer: 1 }, { id: 'b', prompt: 'Capital of CA?', options: ['Sacramento', 'LA'], answer: 0 }];
  it('the seeded starter course is published with lessons, a quiz and a final exam', async () => {
    const list = await admin.get('/api/academy/courses');
    const fundamentals = list.body.find((c: any) => c.title === 'MCA Financing Fundamentals');
    expect(fundamentals.status).toBe('published'); expect(fundamentals.lessons).toBe(4); expect(fundamentals.assessments).toBe(2);
  });
  it('instructor builds a course; publishing requires lessons and a final exam', async () => {
    course = (await admin.post('/api/academy/courses').send({ title: 'Broker Compliance 101' })).body;
    expect((await admin.post(`/api/academy/courses/${course.id}/publish`).send({})).body.error.code).toBe('incomplete_course');
    await admin.post(`/api/academy/courses/${course.id}/lessons`).send({ title: 'Disclosures', body: 'State disclosure rules…', min_seconds: 0 });
    await admin.post(`/api/academy/courses/${course.id}/lessons`).send({ title: 'Timed lesson', body: 'Study…', min_seconds: 120 });
    quiz = (await admin.post(`/api/academy/courses/${course.id}/assessments`).send({ title: 'Quiz', kind: 'quiz', questions: Q, passing_score: 50 })).body;
    exam = (await admin.post(`/api/academy/courses/${course.id}/assessments`).send({ title: 'Final', kind: 'exam', questions: Q, passing_score: 100, max_attempts: 2 })).body;
    expect((await admin.post(`/api/academy/courses/${course.id}/assessments`).send({ title: 'Second exam', kind: 'exam', questions: Q })).status).toBe(409);
    expect((await admin.post(`/api/academy/courses/${course.id}/publish`).send({})).body.status).toBe('published');
    const s = await makeUser(ctx.holdingsId, 'student'); learner = s.agent; learnerId = (await learner.get('/api/auth/me')).body.user.id;
    expect((await admin.post(`/api/academy/courses/${course.id}/enroll`).send({ user_ids: [learnerId] })).body.enrolled).toBe(1);
  });
  it('learners never receive answer keys; minimum study time is enforced; exam gated on lessons', async () => {
    const c = (await learner.get(`/api/academy/my/courses/${course.id}`)).body;
    const t = await learner.post(`/api/academy/my/assessments/${quiz.id}/attempts`).send({});
    expect(JSON.stringify(t.body)).not.toContain('"answer"');
    expect((await learner.post(`/api/academy/my/attempts/${t.body.attempt_id}/submit`).send({ answers: { a: 1, b: 1 } })).body).toMatchObject({ score: 50, passed: true });
    expect((await learner.post(`/api/academy/my/assessments/${exam.id}/attempts`).send({})).body.error.code).toBe('lessons_incomplete');
    const [l1, l2] = c.lessons;
    await learner.get(`/api/academy/my/lessons/${l1.id}`); await learner.get(`/api/academy/my/lessons/${l2.id}`);
    expect((await learner.post(`/api/academy/my/lessons/${l1.id}/complete`).send({})).status).toBe(200);
    expect((await learner.post(`/api/academy/my/lessons/${l2.id}/complete`).send({})).body.error.code).toBe('too_fast');
    await withPlatform((db) => db.query(`UPDATE lesson_progress SET opened_at = now() - interval '3 minutes' WHERE lesson_id = $1`, [l2.id]));
    expect((await learner.post(`/api/academy/my/lessons/${l2.id}/complete`).send({})).status).toBe(200);
  });
  it('exam: server grading, attempt limit, certificate issued on pass and publicly verifiable', async () => {
    const t1 = (await learner.post(`/api/academy/my/assessments/${exam.id}/attempts`).send({})).body;
    expect((await learner.post(`/api/academy/my/attempts/${t1.attempt_id}/submit`).send({ answers: { a: 1, b: 1 } })).body.passed).toBe(false);
    expect((await learner.post(`/api/academy/my/attempts/${t1.attempt_id}/submit`).send({ answers: { a: 1, b: 0 } })).body.error.code).toBe('already_submitted');
    const t2 = (await learner.post(`/api/academy/my/assessments/${exam.id}/attempts`).send({})).body;
    const pass = await learner.post(`/api/academy/my/attempts/${t2.attempt_id}/submit`).send({ answers: { a: 1, b: 0 } });
    expect(pass.body.passed).toBe(true);
    expect(pass.body.certificate.serial).toMatch(/^MCA-\d{4}-[0-9A-F]{10}$/);
    expect((await learner.post(`/api/academy/my/assessments/${exam.id}/attempts`).send({})).status).toBe(409);
    const v = await request(ctx.app).get(`/api/certificates/${pass.body.certificate.serial}`);
    expect(v.body.valid).toBe(true); expect(v.body.course_title).toBe('Broker Compliance 101');
    expect((await request(ctx.app).get('/api/certificates/MCA-2026-0000000000')).status).toBe(404);
    const roster = (await admin.get(`/api/academy/courses/${course.id}`)).body.roster;
    expect(roster[0].status).toBe('completed'); expect(roster[0].certificate).toBe(pass.body.certificate.serial);
  });
  it('students cannot reach staff areas or instructor endpoints', async () => {
    expect((await learner.get('/api/academy/courses')).status).toBe(403);
    expect((await learner.get('/api/crm/leads')).status).toBe(403);
  });
});

describe('Customer portal', () => {
  let lead: any; let customer: any; let token: string;
  it('staff invites a CRM lead; activation is one-time and requires a strong password', async () => {
    lead = (await admin.post('/api/crm/leads').send({ first_name: 'Rosa', last_name: 'Diaz', email: 'rosa.diaz@example.test', source: 'web' })).body.lead;
    const inv = await admin.post('/api/portal/invites').send({ lead_id: lead.id });
    expect(inv.status).toBe(201); expect(inv.body.delivery).toBe('held_local');
    token = inv.body.activation_link.split('/portal/activate/')[1];
    expect((await lastOutboxBody('rosa.diaz@example.test'))).toContain('/portal/activate/');
    expect((await request(ctx.app).post(`/api/portal-activate/${token}`).send({ password: 'short' })).status).toBe(400);
    expect((await request(ctx.app).post(`/api/portal-activate/${token}`).send({ password: 'Rosa-Portal-Password-2026' })).status).toBe(200);
    expect((await request(ctx.app).post(`/api/portal-activate/${token}`).send({ password: 'Another-Password-2026' })).status).toBe(401);
    customer = request.agent(ctx.app);
    expect((await customer.post('/api/auth/login').send({ email: 'rosa.diaz@example.test', password: 'Rosa-Portal-Password-2026' })).status).toBe(200);
  });
  it('customer sees only their own profile and cannot reach staff APIs', async () => {
    const me = await customer.get('/api/portal/customer/me');
    expect(me.body.client.first_name).toBe('Rosa');
    for (const p of ['/api/crm/leads', `/api/crm/leads/${lead.id}`, '/api/documents', '/api/agreements/packets', '/api/tenant/structure', '/api/events/recent', '/api/mission/network', '/api/portal/messages'])
      expect((await customer.get(p)).status).toBe(403);
  });
  it('two-way secure messages create a staff follow-up task', async () => {
    expect((await customer.post('/api/portal/customer/messages').send({ body: 'When is my next payment?' })).status).toBe(201);
    expect((await admin.get(`/api/portal/messages?lead_id=${lead.id}`)).body[0].body).toBe('When is my next payment?');
    expect((await admin.get('/api/tasks')).body.some((t: any) => t.title === 'Reply to client portal message' && t.related_id === lead.id)).toBe(true);
    await admin.post('/api/portal/messages').send({ lead_id: lead.id, body: 'Your first draft is January 5.' });
    expect((await customer.get('/api/portal/customer/me')).body.unread_messages).toBe(1);
    expect((await customer.get('/api/portal/customer/messages')).body.map((m: any) => m.direction)).toEqual(['from_customer', 'to_customer']);
  });
  it('document upload validates the file type by content and stores it encrypted against the lead', async () => {
    const fake = await customer.post('/api/portal/customer/documents').send({ name: 'paystub.pdf', mime: 'application/pdf', content_base64: Buffer.from('not a pdf').toString('base64') });
    expect(fake.status).toBe(400);
    const ok = await customer.post('/api/portal/customer/documents').send({ name: 'paystub.pdf', mime: 'application/pdf', content_base64: Buffer.from('%PDF-1.4 test').toString('base64') });
    expect(ok.status).toBe(201);
    expect((await customer.get('/api/portal/customer/documents')).body.length).toBe(1);
  });
  it('customer can open a signing link for their own pending agreement only', async () => {
    const tpl = (await admin.get('/api/agreements/templates')).body.find((t: any) => t.key === 'slf_service_agreement');
    const v = { client_id: 'SLS-9', client_full_name: 'Rosa Diaz', agreement_date: '2026-12-04', street_address: '1 Main St, Bonita, CA', primary_phone: '6195550100', client_email: 'rosa.diaz@example.test', fee_total: '599.00', monthly_assurance_fee: '30.00', client_ssn: '900-00-0001', client_dob: '1992-03-04', employer_name: 'Test Employer Inc (TEST)', employer_address: '1 Test Way, San Diego CA 92101', employer_phone: '(619) 555-0100', employer_for_income: 'Test Employer Inc (TEST)' };
    const pk = (await admin.post('/api/agreements/packets').send({ template_id: tpl.id, lead_id: lead.id, values: v, client: { name: 'Rosa Diaz', email: 'rosa.diaz@example.test' } })).body;
    expect((await customer.post(`/api/portal/customer/agreements/${pk.id}/sign`).send({})).status).toBe(409);   // still a draft
    await admin.post(`/api/agreements/packets/${pk.id}/send`).send({});
    expect((await customer.get('/api/portal/customer/agreements')).body[0].status).toBe('sent');
    const link = await customer.post(`/api/portal/customer/agreements/${pk.id}/sign`).send({});
    expect(link.body.signing_link).toContain('/sign/');
    const otherLead = (await admin.post('/api/crm/leads').send({ first_name: 'Other', last_name: 'Person', email: 'other.person@example.test' })).body.lead;
    const pk2 = (await admin.post('/api/agreements/packets').send({ template_id: tpl.id, lead_id: otherLead.id, values: { ...v, client_full_name: 'Other Person', client_email: 'other.person@example.test' }, client: { name: 'Other Person' } })).body;
    expect(pk2.id).toBeTruthy();
    await admin.post(`/api/agreements/packets/${pk2.id}/send`).send({});
    expect((await customer.post(`/api/portal/customer/agreements/${pk2.id}/sign`).send({})).status).toBe(404);
  });
});
