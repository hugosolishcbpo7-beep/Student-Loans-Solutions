import type { Db } from '../../db/pool.js';
import { audit } from '../../sentinel/audit.js';
import { encrypt } from '../../sentinel/crypto.js';
import { bus } from '../../events/bus.js';
import { workflowDoc } from './schemas.js';
import type { z } from 'zod';

type WF = z.infer<typeof workflowDoc>;
type Step = WF['steps'][number];
export interface Subject { type: 'record' | 'lead'; id: string; entity?: string; data: Record<string, unknown> }

function test(cond: { field: string; op: string; value?: unknown }, data: Record<string, unknown>) {
  const v = data[cond.field];
  switch (cond.op) {
    case 'eq': return String(v) === String(cond.value);
    case 'neq': return String(v) !== String(cond.value);
    case 'gt': return Number(v) > Number(cond.value);
    case 'gte': return Number(v) >= Number(cond.value);
    case 'lt': return Number(v) < Number(cond.value);
    case 'lte': return Number(v) <= Number(cond.value);
    case 'contains': return String(v ?? '').toLowerCase().includes(String(cond.value ?? '').toLowerCase());
    case 'empty': return v === undefined || v === null || v === '';
    case 'not_empty': return !(v === undefined || v === null || v === '');
  }
  return false;
}

async function applyStep(db: Db, tenantId: string, runId: string, s: Step, subj: Subject): Promise<{ outcome: string; halt?: 'stop' | 'approval' }> {
  switch (s.type) {
    case 'condition': {
      const ok = test(s.condition, subj.data);
      return ok || s.on_false === 'continue' ? { outcome: ok ? 'condition passed' : 'condition false, continuing' } : { outcome: 'condition false, stopped', halt: 'stop' };
    }
    case 'set_field':
      if (subj.type !== 'record') throw new Error('set_field only applies to custom records');
      await db.query(`UPDATE custom_records SET data = jsonb_set(data, ARRAY[$2::text], $3::jsonb), updated_at = now() WHERE id = $1`, [subj.id, s.field, JSON.stringify(s.value)]);
      subj.data[s.field] = s.value;
      return { outcome: `set ${s.field}` };
    case 'set_status':
      if (subj.type === 'record') await db.query(`UPDATE custom_records SET status = $2, updated_at = now() WHERE id = $1`, [subj.id, s.status]);
      else await db.query(`UPDATE leads SET status = $2, updated_at = now() WHERE id = $1`, [subj.id, s.status]);
      return { outcome: `status → ${s.status}` };
    case 'create_task': {
      const t = await db.query(
        `INSERT INTO tasks (tenant_id, title, due_at, related_type, related_id, created_by_type, created_by)
         VALUES ($1,$2, CASE WHEN $3::float IS NULL THEN NULL ELSE now() + make_interval(secs => $3::float * 3600) END, $4,$5,'workflow',$6) RETURNING id`,
        [tenantId, s.title, s.due_in_hours ?? null, subj.type, subj.id, runId]);
      return { outcome: `task ${t.rows[0].id}` };
    }
    case 'notify':
      await db.query(`INSERT INTO outbox_messages (tenant_id, channel, recipient, subject, body_enc) VALUES ($1,'internal','tenant:notifications',$2,$3)`,
        [tenantId, 'Workflow notification', encrypt(s.message, 'outbox:tenant:notifications')]);
      bus.publish({ tenantId, type: 'notification', payload: { message: s.message } });
      return { outcome: 'notification recorded' };
    case 'require_approval': {
      const a = await db.query(
        `INSERT INTO approvals (tenant_id, kind, requested_by_type, requested_by, summary, payload) VALUES ($1,'workflow.step','workflow',$2,$3,$4) RETURNING id`,
        [tenantId, runId, s.summary, JSON.stringify({ run_id: runId, step_id: s.id })]);
      return { outcome: `awaiting approval ${a.rows[0].id}`, halt: 'approval' };
    }
  }
}

async function execute(db: Db, tenantId: string, runId: string, wf: WF, subj: Subject, startIndex: number, priorSteps: unknown[]) {
  const steps = [...priorSteps];
  let status: 'succeeded' | 'failed' | 'waiting_approval' = 'succeeded'; let error: string | null = null;
  for (let i = startIndex; i < wf.steps.length; i++) {
    const s = wf.steps[i];
    let attempt = 0; let done = false;
    while (!done) {
      attempt++;
      await db.query('SAVEPOINT wf_step');
      try {
        const r = await applyStep(db, tenantId, runId, s, subj);
        await db.query('RELEASE SAVEPOINT wf_step');
        steps.push({ index: i, id: s.id, type: s.type, outcome: r.outcome, attempt });
        done = true;
        if (r.halt === 'stop') { i = wf.steps.length; }
        if (r.halt === 'approval') { status = 'waiting_approval'; i = wf.steps.length; }
      } catch (e) {
        await db.query('ROLLBACK TO SAVEPOINT wf_step');
        if (attempt > wf.max_retries) {
          steps.push({ index: i, id: s.id, type: s.type, outcome: 'failed', error: (e as Error).message, attempt });
          status = 'failed'; error = `step ${s.id}: ${(e as Error).message}`; done = true; i = wf.steps.length;
        }
      }
    }
  }
  await db.query(`UPDATE workflow_runs SET status = $2, steps = $3, error = $4, finished_at = CASE WHEN $2 = 'waiting_approval' THEN NULL ELSE now() END WHERE id = $1`,
    [runId, status, JSON.stringify(steps), error]);
  await audit(db, { tenantId, actorType: 'workflow', actorId: runId, action: `workflow.${status}`, targetType: subj.type, targetId: subj.id });
  bus.publish({ tenantId, type: 'workflow.completed', payload: { run_id: runId, status, workflow: (wf as any).name } });
  return { run_id: runId, status, steps, error };
}

/** Fire all published workflows of this tenant matching the event. Executes in the caller's transaction. */
export async function runTriggered(db: Db, tenantId: string, event: WF['trigger']['event'], subj: Subject, onlyKey?: string) {
  const r = await db.query(`SELECT key, version, document FROM config_documents WHERE tenant_id = $1 AND kind = 'workflow' AND status = 'published'`, [tenantId]);
  const results = [];
  for (const row of r.rows) {
    const wf = row.document as WF;
    if (!wf.enabled || wf.trigger.event !== event) continue;
    if (onlyKey && row.key !== onlyKey) continue;
    if (wf.trigger.entity && wf.trigger.entity !== subj.entity) continue;
    const run = await db.query(
      `INSERT INTO workflow_runs (tenant_id, workflow_key, workflow_version, trigger, subject_type, subject_id, status) VALUES ($1,$2,$3,$4,$5,$6,'running') RETURNING id`,
      [tenantId, row.key, row.version, event, subj.type, subj.id]);
    results.push(await execute(db, tenantId, run.rows[0].id, wf, subj, 0, []));
  }
  return results;
}

/** Resume a run after its approval step was approved. */
export async function resumeRun(db: Db, tenantId: string, runId: string) {
  const run = (await db.query(`SELECT * FROM workflow_runs WHERE id = $1 AND status = 'waiting_approval' FOR UPDATE`, [runId])).rows[0];
  if (!run) return null;
  const cfg = (await db.query(`SELECT document FROM config_documents WHERE tenant_id = $1 AND kind = 'workflow' AND key = $2 AND version = $3`, [tenantId, run.workflow_key, run.workflow_version])).rows[0];
  const subjRow = run.subject_type === 'record'
    ? (await db.query(`SELECT entity_key, data FROM custom_records WHERE id = $1`, [run.subject_id])).rows[0]
    : (await db.query(`SELECT to_jsonb(l) - 'custom' AS data FROM leads l WHERE id = $1`, [run.subject_id])).rows[0];
  const prior = run.steps as any[];
  const last = prior[prior.length - 1];
  prior[prior.length - 1] = { ...last, outcome: 'approved' };
  return execute(db, tenantId, runId, cfg.document, { type: run.subject_type, id: run.subject_id, entity: subjRow.entity_key, data: subjRow.data }, last.index + 1, prior);
}

/** Mark a run failed after its approval was rejected. */
export async function rejectRun(db: Db, tenantId: string, runId: string, reason: string) {
  await db.query(`UPDATE workflow_runs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1 AND status = 'waiting_approval'`, [runId, `approval rejected: ${reason}`]);
  await audit(db, { tenantId, actorType: 'workflow', actorId: runId, action: 'workflow.rejected' });
}
