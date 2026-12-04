import { describe, it, expect, beforeAll } from 'vitest';
import { getCtx, makeUser, publishConfig } from './helpers.js';
import { evaluateFormula } from '../server/src/modules/designer/formula.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
let admin: Awaited<ReturnType<typeof makeUser>>['agent'];

const enrollment = {
  label: 'Enrollment', plural: 'Enrollments', title_field: 'client_name', statuses: ['intake', 'review', 'approved'],
  fields: [
    { key: 'client_name', label: 'Client name', type: 'text', required: true, searchable: true },
    { key: 'email', label: 'Email', type: 'email', unique: true },
    { key: 'balance', label: 'Balance', type: 'currency', required: true, min: 0 },
    { key: 'fee_pct', label: 'Fee %', type: 'percentage', default: 10 },
    { key: 'fee', label: 'Fee', type: 'formula', formula: 'balance * fee_pct / 100' },
    { key: 'program', label: 'Program', type: 'dropdown', options: ['IDR', 'PSLF', 'Consolidation'] },
    { key: 'notes_internal', label: 'Internal notes', type: 'long_text', internal_only: true },
  ],
};

beforeAll(async () => {
  ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
});

describe('Formula engine (no eval)', () => {
  it('computes arithmetic with precedence', () => { expect(evaluateFormula('a + b * 2', { a: 1, b: 3 })).toBe(7); expect(evaluateFormula('(a + b) * 2', { a: 1, b: 3 })).toBe(8); });
  it('rejects code injection', () => { expect(() => evaluateFormula('process.exit()', {})).toThrow(); expect(() => evaluateFormula('a; b', {})).toThrow(); });
  it('returns null when a referenced value is missing', () => { expect(evaluateFormula('a * 2', {})).toBeNull(); });
});

describe('System Designer', () => {
  it('creates a custom entity with fields, validates and publishes it', async () => {
    const { draft, publish } = await publishConfig(admin, 'entity', 'enrollment', enrollment);
    expect(draft.status).toBe('draft');
    expect(publish.status).toBe(200);
    expect(publish.body.config.status).toBe('published');
  });
  it('rejects invalid configuration (schema validation)', async () => {
    const r = await admin.post('/api/designer/configs').send({ kind: 'entity', key: 'bad', document: { label: 'x', plural: 'x', title_field: 'nope', fields: [{ key: 'a', label: 'A', type: 'dropdown' }] } });
    expect(r.status).toBe(400);
  });
  it('validates records against the published entity, computes formulas, enforces uniqueness', async () => {
    const bad = await admin.post('/api/records/enrollment').send({ data: { email: 'nope', balance: -5, program: 'Other' } });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.details)).toEqual(expect.arrayContaining(['client_name', 'email', 'balance', 'program']));
    const ok = await admin.post('/api/records/enrollment').send({ data: { client_name: 'Ana Ruiz', email: 'ana@x.test', balance: 25000, program: 'IDR' } });
    expect(ok.status).toBe(201);
    expect(ok.body.record.data.fee).toBe(2500);            // formula with default fee_pct 10
    expect(ok.body.record.status).toBe('intake');
    const dup = await admin.post('/api/records/enrollment').send({ data: { client_name: 'Other', email: 'ana@x.test', balance: 1 } });
    expect(dup.body.error.details.email).toBe('must be unique');
  });
  it('hides internal-only fields from users without write access', async () => {
    await admin.post('/api/records/enrollment').send({ data: { client_name: 'Internal Test', balance: 1, notes_internal: 'secret note' } });
    const { agent } = await makeUser(ctx.holdingsId, 'auditor');
    const r = await agent.get('/api/records/enrollment');
    expect(JSON.stringify(r.body.records)).not.toContain('secret note');
  });
  it('configures a form; dependency check rejects forms referencing unknown fields', async () => {
    const bad = await publishConfig(admin, 'form', 'enrollment_bad', { entity: 'enrollment', title: 'X', steps: [{ title: 'S', fields: [{ key: 'ghost' }] }] });
    expect(bad.publish.status).toBe(422);
    expect(JSON.stringify(bad.publish.body)).toContain('ghost');
    const ok = await publishConfig(admin, 'form', 'enrollment_intake', { entity: 'enrollment', title: 'Enrollment intake', customer_facing: true,
      steps: [{ title: 'Client', fields: [{ key: 'client_name' }, { key: 'email' }] }, { title: 'Program', fields: [{ key: 'program' }, { key: 'balance' }, { key: 'fee_pct', visible_if: { field: 'program', op: 'eq', value: 'IDR' } }] }] });
    expect(ok.publish.status).toBe(200);
  });
  it('builds a workflow that executes on record creation (condition, status, task, notify)', async () => {
    const wf = await publishConfig(admin, 'workflow', 'large_balance_review', {
      name: 'Large balance review', trigger: { event: 'record.created', entity: 'enrollment' },
      steps: [
        { id: 'check', type: 'condition', condition: { field: 'balance', op: 'gte', value: 50000 } },
        { id: 'status', type: 'set_status', status: 'review' },
        { id: 'task', type: 'create_task', title: 'Review large enrollment', due_in_hours: 24 },
        { id: 'tell', type: 'notify', message: 'Large enrollment needs review' },
      ] });
    expect(wf.publish.status).toBe(200);
    const small = await admin.post('/api/records/enrollment').send({ data: { client_name: 'Small', balance: 100 } });
    expect(small.body.workflow_runs[0].steps.at(-1).outcome).toContain('stopped');
    expect(small.body.record.status).toBe('intake');
    const big = await admin.post('/api/records/enrollment').send({ data: { client_name: 'Big', balance: 90000 } });
    expect(big.body.workflow_runs[0].status).toBe('succeeded');
    expect(big.body.record.status).toBe('review');
    const tasks = await admin.get('/api/tasks');
    expect(tasks.body.some((t: any) => t.title === 'Review large enrollment' && t.related_id === big.body.record.id)).toBe(true);
  });
  it('pauses workflows at approval steps and resumes when a human approves', async () => {
    await publishConfig(admin, 'workflow', 'approval_gate', { name: 'Gate', trigger: { event: 'record.created', entity: 'enrollment' },
      steps: [{ id: 'gate', type: 'condition', condition: { field: 'program', op: 'eq', value: 'PSLF' } }, { id: 'ask', type: 'require_approval', summary: 'Approve PSLF enrollment' }, { id: 'ok', type: 'set_status', status: 'approved' }] });
    const r = await admin.post('/api/records/enrollment').send({ data: { client_name: 'Pslf', balance: 10, program: 'PSLF' } });
    const run = r.body.workflow_runs.find((x: any) => x.status === 'waiting_approval');
    expect(run).toBeDefined();
    const approvals = await admin.get('/api/approvals');
    const a = approvals.body.find((x: any) => x.payload.run_id === run.run_id);
    const d = await admin.post(`/api/approvals/${a.id}/decide`).send({ decision: 'approved' });
    expect(d.status).toBe(200);
    expect(d.body.outcome.status).toBe('succeeded');
    const recs = await admin.get('/api/records/enrollment');
    expect(recs.body.records.find((x: any) => x.id === r.body.record.id).status).toBe('approved');
  });
  it('versions configuration, supports rollback, and keeps history', async () => {
    const v2 = { ...enrollment, fields: [...enrollment.fields, { key: 'school', label: 'School', type: 'text' }] };
    expect((await publishConfig(admin, 'entity', 'enrollment', v2)).publish.status).toBe(200);
    const hist = await admin.get('/api/designer/configs/entity/enrollment/history');
    expect(hist.body.map((h: any) => h.version)).toEqual([2, 1]);
    const v1 = hist.body.find((h: any) => h.version === 1);
    const rb = await admin.post(`/api/designer/configs/${v1.id}/rollback`).send({});
    expect(rb.status).toBe(200);
    expect(rb.body.config.version).toBe(3);
    expect(rb.body.config.document.fields.find((f: any) => f.key === 'school')).toBeUndefined();
    const h2 = await admin.get('/api/designer/configs/entity/enrollment/history');
    expect(h2.body.filter((h: any) => h.status === 'published').length).toBe(1);
  });
  it('never silently destroys data: removing a populated field requires acknowledgement and data is retained', async () => {
    const v = { ...enrollment, fields: enrollment.fields.filter((f) => f.key !== 'program') };
    const r = await publishConfig(admin, 'entity', 'enrollment', v);
    expect(r.publish.status).toBe(409);
    expect(JSON.stringify(r.publish.body)).toContain("field 'program'");
    const ack = await admin.post(`/api/designer/configs/${r.draft.id}/publish`).send({ acknowledge_warnings: true });
    expect(ack.status).toBe(200);
    const c = await (await import('./helpers.js')).ownerClient();
    const n = (await c.query(`SELECT count(*)::int n FROM custom_records WHERE data ? 'program'`)).rows[0].n;
    await c.end();
    expect(n).toBeGreaterThan(0);
  });
  it('blocks incompatible field type changes', async () => {
    const v = { ...enrollment, fields: enrollment.fields.map((f) => (f.key === 'client_name' ? { ...f, type: 'number' } : f)) };
    expect((await publishConfig(admin, 'entity', 'enrollment', v)).publish.status).toBe(422);
  });
  it('creates a workspace and a module that depend on published configuration', async () => {
    const m = await publishConfig(admin, 'module', 'student_loans', { name: 'Student Loans', entities: ['enrollment'], forms: ['enrollment_intake'], workflows: ['large_balance_review'] });
    expect(m.publish.status).toBe(200);
    const w = await publishConfig(admin, 'workspace', 'sls_ops', { name: 'SLS Operations', modules: ['student_loans'], default_path: '/records/enrollment' });
    expect(w.publish.status).toBe(200);
    const missing = await publishConfig(admin, 'module', 'broken', { name: 'Broken', entities: ['does_not_exist'] });
    expect(missing.publish.status).toBe(422);
  });
  it('resolves inheritance: platform defaults overridden by tenant branding', async () => {
    await publishConfig(admin, 'branding', 'default', { product_name: 'Solis Holdings BOSS', colors: { gold: '#ffcc00' } });
    const e = await admin.get('/api/designer/effective/branding/default');
    expect(e.body.effective.product_name).toBe('Solis Holdings BOSS');
    expect(e.body.effective.colors.gold).toBe('#ffcc00');
    expect(e.body.effective.colors.cyan).toBe('#28e0ff');          // inherited from platform
    expect(e.body.layers.map((l: any) => l.scope)).toEqual(['platform', 'tenant']);
  });
  it('rejects unsafe 3D scene configuration values', async () => {
    const r = await admin.post('/api/designer/configs').send({ kind: 'scene', key: 'command_center', document: { rings: [{ radius: 99, tilt_deg: 0, speed: 0, color: 'javascript:alert(1)' }] } });
    expect(r.status).toBe(400);
  });
  it('staff without designer.publish cannot publish', async () => {
    const { agent } = await makeUser(ctx.holdingsId, 'staff');
    expect((await agent.post('/api/designer/configs').send({ kind: 'branding', key: 'x_brand', document: { product_name: 'x', colors: {} } })).status).toBe(403);
  });
});
