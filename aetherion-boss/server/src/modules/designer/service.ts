import type { Db } from '../../db/pool.js';
import { AppError, badRequest, notFound } from '../../lib/errors.js';
import { audit } from '../../sentinel/audit.js';
import { bus } from '../../events/bus.js';
import { DOC_SCHEMAS, SCOPE_ORDER, LAYOUT_MODULES, type ConfigKind, type ScopeLevel, type LayoutModule, entityDoc, layoutDoc } from './schemas.js';
import { evaluateFormula, formulaRefs } from './formula.js';
import type { Principal } from '../../auth/service.js';
import type { z } from 'zod';

export type EntityDoc = z.infer<typeof entityDoc>;

export function validateDoc(kind: ConfigKind, document: unknown) {
  const schema = DOC_SCHEMAS[kind];
  if (!schema) throw badRequest(`Unknown configuration kind ${kind}`);
  return schema.parse(document);
}

async function getPublished(db: Db, tenantId: string | null, kind: string, key: string) {
  const r = await db.query(
    `SELECT * FROM config_documents WHERE kind = $1 AND key = $2 AND status = 'published'
       AND (tenant_id = $3 OR tenant_id IS NULL) ORDER BY (tenant_id IS NULL), version DESC LIMIT 1`, [kind, key, tenantId]);
  return r.rows[0] ?? null;
}

export async function getPublishedEntity(db: Db, tenantId: string, key: string): Promise<{ version: number; doc: EntityDoc } | null> {
  const row = await getPublished(db, tenantId, 'entity', key);
  return row ? { version: row.version, doc: row.document } : null;
}

/** Dependency checks run on validate and before publish. Returns problems (blocking) and warnings. */
export async function dependencyCheck(db: Db, tenantId: string | null, kind: ConfigKind, key: string, doc: any) {
  const problems: string[] = []; const warnings: string[] = [];
  const need = async (k: string, kk: string) => { if (!(await getPublished(db, tenantId, k, kk))) problems.push(`requires published ${k} '${kk}'`); };
  if (kind === 'form') {
    const ent = await getPublished(db, tenantId, 'entity', doc.entity);
    if (!ent) problems.push(`requires published entity '${doc.entity}'`);
    else {
      const fk = new Set(ent.document.fields.map((f: any) => f.key));
      for (const s of doc.steps) for (const f of s.fields) if (!fk.has(f.key)) problems.push(`form field '${f.key}' not in entity '${doc.entity}'`);
    }
  }
  if (kind === 'workflow' && doc.trigger.entity) await need('entity', doc.trigger.entity);
  if (kind === 'module') {
    for (const e of doc.entities) await need('entity', e);
    for (const f of doc.forms) await need('form', f);
    for (const w of doc.workflows) await need('workflow', w);
  }
  if (kind === 'layout') {
    if (!(LAYOUT_MODULES as readonly string[]).includes(key)) problems.push(`'${key}' is not a customizable module (${LAYOUT_MODULES.join(', ')})`);
    const fields = doc.sections.flatMap((s: any) => s.fields);
    const keys = new Set(fields.map((f: any) => f.key));
    if (key === 'budget') for (const f of fields) {
      if (f.type !== 'currency') problems.push(`budget line '${f.key}' must be a currency field (monthly amount)`);
      if (!f.budget_group) problems.push(`budget line '${f.key}' needs a group: income or expense`);
    }
    for (const f of fields) if (f.type === 'formula') for (const ref of formulaRefs(f.formula)) if (!keys.has(ref)) problems.push(`formula ${f.key} references unknown field '${ref}'`);
    const prev = tenantId ? (await db.query(`SELECT document FROM config_documents WHERE kind = 'layout' AND key = $1 AND status = 'published' AND tenant_id = $2 ORDER BY version DESC LIMIT 1`, [key, tenantId])).rows[0]?.document : null;
    if (prev && (LAYOUT_MODULES as readonly string[]).includes(key)) {
      const prevFields = prev.sections.flatMap((s: any) => s.fields);
      for (const f of fields) { const o = prevFields.find((x: any) => x.key === f.key); if (o && o.type !== f.type) problems.push(`field '${f.key}' type change ${o.type} → ${f.type} is not allowed once published (add a new field instead)`); }
      for (const k of prevFields.map((f: any) => f.key).filter((k: string) => !keys.has(k))) {
        const c = key === 'budget'
          ? await db.query(`SELECT count(*)::int n FROM budget_items WHERE tenant_id = $1 AND form_key = $2`, [tenantId, `x_${k}`])
          : await db.query(`SELECT count(*)::int n FROM ${MODULE_TABLE[key as Exclude<LayoutModule, 'budget'>]} WHERE tenant_id = $1 AND custom ? $2`, [tenantId, k]);
        if (c.rows[0].n > 0) warnings.push(`field '${k}' removed from the layout; ${c.rows[0].n} record(s) keep their stored value (retained, hidden)`);
      }
    }
  }
  if (kind === 'entity') {
    const keys = new Set(doc.fields.map((f: any) => f.key));
    for (const f of doc.fields) {
      if (f.type === 'formula') for (const ref of formulaRefs(f.formula)) if (!keys.has(ref)) problems.push(`formula ${f.key} references unknown field '${ref}'`);
      if (f.type === 'reference' && f.ref_entity !== key) { if (!(await getPublished(db, tenantId, 'entity', f.ref_entity))) warnings.push(`reference ${f.key} → entity '${f.ref_entity}' is not published yet`); }
    }
    // Data-safety: never silently drop fields that hold data.
    const prev = await getPublished(db, tenantId, 'entity', key);
    if (prev && tenantId) {
      const removed = prev.document.fields.map((f: any) => f.key).filter((k: string) => !keys.has(k));
      for (const k of removed) {
        const c = await db.query(`SELECT count(*)::int n FROM custom_records WHERE tenant_id = $1 AND entity_key = $2 AND data ? $3`, [tenantId, key, k]);
        if (c.rows[0].n > 0) warnings.push(`field '${k}' removed from schema; ${c.rows[0].n} record(s) keep their stored value (retained, hidden)`);
      }
      const typeChanged = doc.fields.filter((f: any) => { const o = prev.document.fields.find((x: any) => x.key === f.key); return o && o.type !== f.type; });
      for (const f of typeChanged) problems.push(`field '${f.key}' type change ${prev.document.fields.find((x: any) => x.key === f.key).type} → ${f.type} requires a migration field (add a new field instead)`);
    }
  }
  return { problems, warnings };
}

export async function createDraft(db: Db, p: Principal, input: { kind: ConfigKind; key: string; scope_level: ScopeLevel; scope_id?: string | null; document: unknown; note?: string }) {
  const tenantId = input.scope_level === 'platform' ? null : p.tenantId;
  if (input.scope_level === 'platform' && !p.platform) throw new AppError(403, 'forbidden', 'Platform configuration requires platform scope');
  if (input.scope_level !== 'platform' && !tenantId) throw badRequest('Tenant context required');
  // Custom fields validate stored data, so they must be the same for everyone in the tenant.
  if (input.kind === 'layout' && input.scope_level !== 'tenant') throw badRequest('Module layouts (custom fields) are tenant-wide; use scope "tenant"');
  if (['role', 'user', 'business', 'department', 'team'].includes(input.scope_level) && !input.scope_id) throw badRequest(`Scope "${input.scope_level}" needs a scope_id`);
  const doc = validateDoc(input.kind, input.document);
  const scopeId = input.scope_level === 'tenant' ? tenantId : input.scope_id ?? null;
  const v = await db.query(
    `SELECT coalesce(max(version),0)+1 AS next FROM config_documents WHERE tenant_id IS NOT DISTINCT FROM $1 AND scope_level = $2
       AND scope_id IS NOT DISTINCT FROM $3 AND kind = $4 AND key = $5`, [tenantId, input.scope_level, scopeId, input.kind, input.key]);
  const r = await db.query(
    `INSERT INTO config_documents (tenant_id, scope_level, scope_id, kind, key, version, status, document, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9) RETURNING *`,
    [tenantId, input.scope_level, scopeId, input.kind, input.key, v.rows[0].next, JSON.stringify(doc), input.note ?? null, p.userId]);
  await audit(db, { tenantId, actorType: 'user', actorId: p.userId, action: 'designer.draft', targetType: input.kind, targetId: `${input.key}@v${v.rows[0].next}` });
  return r.rows[0];
}

export async function publish(db: Db, p: Principal, id: string, opts: { acknowledge_warnings?: boolean } = {}) {
  const r = await db.query('SELECT * FROM config_documents WHERE id = $1 FOR UPDATE', [id]);
  const c = r.rows[0];
  if (!c) throw notFound('Configuration not found');
  if (c.tenant_id === null && !p.platform) throw new AppError(403, 'forbidden', 'Platform configuration requires platform scope');
  if (c.status !== 'draft') throw badRequest(`Only drafts can be published (status: ${c.status})`);
  validateDoc(c.kind, c.document);
  const dep = await dependencyCheck(db, c.tenant_id, c.kind, c.key, c.document);
  if (dep.problems.length) throw new AppError(422, 'dependency_check_failed', 'Dependency check failed', dep);
  if (dep.warnings.length && !opts.acknowledge_warnings) throw new AppError(409, 'acknowledgement_required', 'Publishing has consequences that must be acknowledged', dep);
  await db.query(
    `UPDATE config_documents SET status = 'superseded' WHERE status = 'published' AND tenant_id IS NOT DISTINCT FROM $1
       AND scope_level = $2 AND scope_id IS NOT DISTINCT FROM $3 AND kind = $4 AND key = $5`, [c.tenant_id, c.scope_level, c.scope_id, c.kind, c.key]);
  const out = await db.query(`UPDATE config_documents SET status = 'published', published_at = now() WHERE id = $1 RETURNING *`, [id]);
  await audit(db, { tenantId: c.tenant_id, actorType: 'user', actorId: p.userId, action: 'designer.publish', targetType: c.kind, targetId: `${c.key}@v${c.version}`, detail: { warnings: dep.warnings } });
  bus.publish({ tenantId: c.tenant_id, type: 'designer.published', payload: { kind: c.kind, key: c.key, version: c.version } });
  return { config: out.rows[0], warnings: dep.warnings };
}

/** Rollback/restore: copies an earlier version's document into a NEW version and publishes it. History is never rewritten. */
export async function rollback(db: Db, p: Principal, id: string) {
  const src = (await db.query('SELECT * FROM config_documents WHERE id = $1', [id])).rows[0];
  if (!src) throw notFound('Configuration not found');
  const draft = await createDraft(db, p, { kind: src.kind, key: src.key, scope_level: src.scope_level, scope_id: src.scope_id, document: src.document, note: `Restored from v${src.version}` });
  const res = await publish(db, p, draft.id, { acknowledge_warnings: true });
  await audit(db, { tenantId: src.tenant_id, actorType: 'user', actorId: p.userId, action: 'designer.rollback', targetType: src.kind, targetId: `${src.key}: v${src.version} → v${draft.version}` });
  return res;
}

export async function archive(db: Db, p: Principal, kind: string, key: string) {
  const r = await db.query(`UPDATE config_documents SET status = 'archived' WHERE kind = $1 AND key = $2 AND status = 'published' AND tenant_id = $3 RETURNING id`, [kind, key, p.tenantId]);
  if (!r.rowCount) throw notFound('No published configuration to archive');
  await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'designer.archive', targetType: kind, targetId: key });
}

function deepMerge(a: any, b: any): any {
  if (Array.isArray(a) || Array.isArray(b) || typeof a !== 'object' || typeof b !== 'object' || !a || !b) return b ?? a;
  const out: any = { ...a };
  for (const k of Object.keys(b)) out[k] = deepMerge(a[k], b[k]);
  return out;
}

/** Effective configuration: Platform → Tenant → Business → Department → Team → Role → User (later wins). */
export async function resolveEffective(db: Db, tenantId: string | null, kind: ConfigKind, key: string, ctx: Partial<Record<ScopeLevel, string[]>> = {}) {
  const r = await db.query(
    `SELECT scope_level, scope_id, version, document FROM config_documents
      WHERE kind = $1 AND key = $2 AND status = 'published' AND (tenant_id IS NULL OR tenant_id = $3)`, [kind, key, tenantId]);
  const layers = r.rows
    .filter((row) => row.scope_level === 'platform' || row.scope_level === 'tenant' || (ctx[row.scope_level as ScopeLevel] ?? []).includes(row.scope_id))
    .sort((x, y) => SCOPE_ORDER.indexOf(x.scope_level) - SCOPE_ORDER.indexOf(y.scope_level));
  // Tabs merge per path, so a role layer that only hides one tab keeps the tenant's renames and order for the others.
  const merge = kind === 'tabs'
    ? (acc: any, d: any) => { const m = new Map<string, any>((acc.items ?? []).map((i: any) => [i.path, i])); for (const i of d.items ?? []) m.set(i.path, { ...m.get(i.path), ...i }); return { items: [...m.values()] }; }
    : deepMerge;
  return { effective: layers.reduce((acc, l) => merge(acc, l.document), {}), layers: layers.map((l) => ({ scope: l.scope_level, version: l.version })) };
}

// ───────────── Custom records ─────────────
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type CheckField = { key: string; type: string; required?: boolean; default?: unknown; min?: number; max?: number; max_length?: number; options?: string[]; formula?: string };

/** Type, range, option and required checks plus formula evaluation; shared by custom records and built-in module custom fields. */
export function checkFields(fields: CheckField[], data: Record<string, unknown>) {
  const errors: Record<string, string> = {};
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.type === 'formula') continue;
    let v = data[f.key];
    if ((v === undefined || v === '' || v === null) && f.default !== undefined) v = f.default;
    if (v === undefined || v === '' || v === null || (Array.isArray(v) && !v.length)) {
      if (f.required) errors[f.key] = 'required';
      continue;
    }
    const s = String(v);
    switch (f.type) {
      case 'number': case 'currency': case 'percentage': {
        const n = Number(v); if (Number.isNaN(n)) { errors[f.key] = 'must be a number'; break; }
        if (f.min !== undefined && n < f.min) errors[f.key] = `must be ≥ ${f.min}`;
        if (f.max !== undefined && n > f.max) errors[f.key] = `must be ≤ ${f.max}`;
        v = n; break;
      }
      case 'boolean': v = v === true || v === 'true'; break;
      case 'email': if (!EMAIL.test(s)) errors[f.key] = 'invalid email'; break;
      case 'url': try { const u = new URL(s); if (!/^https?:$/.test(u.protocol)) throw 0; } catch { errors[f.key] = 'invalid URL'; } break;
      case 'phone': if (!/^\+?[0-9 ()\-.]{7,20}$/.test(s)) errors[f.key] = 'invalid phone'; break;
      case 'date': if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) errors[f.key] = 'invalid date'; break;
      case 'time': if (!/^\d{2}:\d{2}(:\d{2})?$/.test(s)) errors[f.key] = 'invalid time'; break;
      case 'datetime': if (Number.isNaN(Date.parse(s))) errors[f.key] = 'invalid date-time'; break;
      case 'dropdown': if (!f.options!.includes(s)) errors[f.key] = 'not an allowed option'; break;
      case 'multi_select': if (!Array.isArray(v) || v.some((x) => !f.options!.includes(String(x)))) errors[f.key] = 'invalid selection'; break;
      case 'reference': case 'user': if (!/^[0-9a-f-]{36}$/i.test(s)) errors[f.key] = 'must be an id'; break;
      default: if (f.max_length && s.length > f.max_length) errors[f.key] = `max ${f.max_length} characters`;
    }
    out[f.key] = v;
  }
  for (const f of fields.filter((x) => x.type === 'formula')) out[f.key] = evaluateFormula(f.formula!, out);
  return { out, errors };
}

export async function validateRecord(db: Db, tenantId: string, entityKey: string, ent: EntityDoc, data: Record<string, unknown>, excludeId?: string) {
  const { out, errors } = checkFields(ent.fields, data);
  for (const f of ent.fields.filter((x) => x.unique && out[x.key] !== undefined)) {
    const d = await db.query(`SELECT 1 FROM custom_records WHERE tenant_id = $1 AND entity_key = $2 AND data->>$3 = $4 AND archived_at IS NULL AND id IS DISTINCT FROM $5 LIMIT 1`,
      [tenantId, entityKey, f.key, String(out[f.key]), excludeId ?? null]);
    if (d.rowCount) errors[f.key] = 'must be unique';
  }
  if (Object.keys(errors).length) throw new AppError(400, 'validation_failed', 'Record validation failed', errors);
  return out;
}

// ───────────── Custom fields on built-in modules ─────────────
const MODULE_TABLE: Record<Exclude<LayoutModule, 'budget'>, string> = { leads: 'leads', accounts: 'accounts', service_info: 'client_service_info', debts: 'client_debts' };
export type LayoutDoc = z.infer<typeof layoutDoc>;
export const layoutFields = (d: LayoutDoc) => d.sections.flatMap((s) => s.fields);

/** The tenant's published layout for a built-in module (custom fields), or null when none is published. */
export async function getLayout(db: Db, tenantId: string, module: LayoutModule): Promise<LayoutDoc | null> {
  const r = await db.query(`SELECT document FROM config_documents WHERE kind = 'layout' AND key = $1 AND status = 'published' AND tenant_id = $2 AND scope_level = 'tenant'
                             ORDER BY version DESC LIMIT 1`, [module, tenantId]);
  return r.rows[0]?.document ?? null;
}

/** Validates custom-field input for a built-in module record against the published layout and returns the value to store.
 *  - keys not in the layout are refused (no silent junk);
 *  - the whole result is re-checked (so required fields stay required on edit);
 *  - values the record holds for fields no longer in the layout are kept untouched (removing a field never deletes data). */
export async function validateCustom(db: Db, tenantId: string, module: LayoutModule, incoming: Record<string, unknown>, prev: Record<string, unknown> = {}) {
  const layout = await getLayout(db, tenantId, module);
  const fields = layout ? layoutFields(layout) : [];
  const known = new Set(fields.map((f) => f.key));
  const unknown = Object.keys(incoming).filter((k) => !known.has(k));
  if (unknown.length) throw new AppError(400, 'validation_failed', 'Unknown custom field', Object.fromEntries(unknown.map((k) => [k, 'not a field in the published layout'])));
  const current = Object.fromEntries(Object.entries(prev ?? {}).filter(([k]) => known.has(k)));
  const { out, errors } = checkFields(fields, { ...current, ...incoming });
  if (Object.keys(errors).length) throw new AppError(400, 'validation_failed', 'Custom field validation failed', errors);
  const retained = Object.fromEntries(Object.entries(prev ?? {}).filter(([k]) => !known.has(k)));
  return { ...retained, ...out };
}
