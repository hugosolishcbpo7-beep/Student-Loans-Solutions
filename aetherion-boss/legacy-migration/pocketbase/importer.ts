/**
 * PocketBase → Aetherion (PostgreSQL) importer — the data path for retiring PocketBase.
 *
 * Reads a PocketBase `pb_data/data.db` READ-ONLY (Node's built-in SQLite; no extra dependency) plus its
 * `pb_data/storage` file tree, and moves business data into the Aetherion tenant:
 *
 *   users                 → users (same email ⇒ matched, never overwritten). Passwords keep working:
 *                           the bcrypt hash is stored as `legacy-bcrypt$…` and upgraded to Argon2id on the
 *                           first successful login. Roles: admin → tenant_admin, member → staff.
 *   leads                 → leads (+ note activity, + follow-up task). Original status/fields kept in `custom`.
 *   agreements (legacy)   → encrypted evidence document + timeline entry on the lead. Plaintext signing
 *                           tokens are NOT imported (they are invalidated); unsigned ones get a re-send task.
 *   agreement_packets     → encrypted evidence document (fields, signatures, ordered audit events with their
 *   + agreement_audit_events  original hashes) + draft/signed PDFs copied into the encrypted document store.
 *   user_mfa              → users with TOTP enabled are set to require Aetherion MFA (PIN) — secrets are not
 *                           copied (they are encrypted with PocketBase's key and Aetherion uses its own MFA).
 *   app_sessions, auth_challenges → not migrated (ephemeral); every legacy session is invalid after cut-over.
 *
 * Idempotent: every source row is recorded in legacy_import_map with a sha256 fingerprint; re-runs skip it.
 * `verifyImport` re-reads the source and proves every row is mapped to a live target with the same fingerprint.
 * Dry-run executes everything inside a transaction that is rolled back, and reports what would happen.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { withPlatform, type Db } from '../../server/src/db/pool.js';
import { audit } from '../../server/src/sentinel/audit.js';
import { storeDocument } from '../../server/src/modules/documents/store.js';

export interface ImportOptions { dbPath: string; storageDir?: string; tenantSlug?: string; businessSlug?: string; dryRun?: boolean; actorId?: string | null }
type Row = Record<string, any>;
type Tally = { source: number; imported: number; matched: number; skipped: number; notes: string[] };

const LEGACY_PREFIX = 'legacy-bcrypt$';
const sha = (v: unknown) => crypto.createHash('sha256').update(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest('hex');
const pbDate = (v: unknown) => (typeof v === 'string' && v.trim() ? new Date(v.replace(' ', 'T')) : null);
const json = (v: unknown) => { if (v === null || v === undefined || v === '') return null; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return v; } };
const STATUS: Record<string, string> = { New: 'new', Contacted: 'contacted', 'In review': 'contacted', Qualified: 'qualified', Closed: 'lost' };

class DryRunRollback extends Error {}

function openSource(dbPath: string) {
  if (!fs.existsSync(dbPath)) throw new Error(`PocketBase database not found: ${dbPath}`);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const tables = new Set((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Row[]).map((r) => r.name as string));
  const rows = (t: string): Row[] => (tables.has(t) ? (db.prepare(`SELECT * FROM "${t}"`).all() as Row[]) : []);
  const collectionId = (name: string): string | null => (tables.has('_collections') ? ((db.prepare(`SELECT id FROM _collections WHERE name = ?`).get(name) as Row | undefined)?.id ?? null) : null);
  return { db, tables, rows, collectionId };
}

/** Fingerprint of one source record, excluding volatile/secret columns that must not be compared later. */
const fingerprint = (r: Row) => { const { password: _p, tokenKey: _t, ...rest } = r; return sha(rest); };

export async function importPocketBase(o: ImportOptions) {
  const src = openSource(o.dbPath);
  const fileFingerprint = sha(fs.readFileSync(o.dbPath));
  const report: Record<string, Tally> = {};
  const tally = (k: string) => (report[k] ??= { source: 0, imported: 0, matched: 0, skipped: 0, notes: [] });
  let runId = '';
  try {
    await withPlatform(async (db) => {
      const tenant = (await db.query(`SELECT id FROM tenants WHERE slug = $1`, [o.tenantSlug ?? 'solis-holdings'])).rows[0];
      if (!tenant) throw new Error(`Target tenant not found: ${o.tenantSlug ?? 'solis-holdings'}`);
      const T = tenant.id as string;
      const business = (await db.query(`SELECT id FROM businesses WHERE tenant_id = $1 AND slug = $2`, [T, o.businessSlug ?? 'student-loans-solutions'])).rows[0];
      runId = (await db.query(`INSERT INTO legacy_import_runs (source, source_fingerprint, dry_run, tenant_id, started_by) VALUES ('pocketbase',$1,$2,$3,$4) RETURNING id`,
        [fileFingerprint, !!o.dryRun, T, o.actorId ?? null])).rows[0].id;
      const mapped = async (col: string, id: string) => (await db.query(`SELECT target_id FROM legacy_import_map WHERE source = 'pocketbase' AND source_collection = $1 AND source_id = $2`, [col, id])).rows[0]?.target_id as string | undefined;
      const record = (col: string, r: Row, type: string, target: string, outcome: 'imported' | 'matched_existing') => db.query(
        `INSERT INTO legacy_import_map (source, source_collection, source_id, source_sha256, target_type, target_id, tenant_id, outcome, run_id) VALUES ('pocketbase',$1,$2,$3,$4,$5,$6,$7,$8)`,
        [col, r.id, fingerprint(r), type, target, T, outcome, runId]);
      const roleId = async (key: string) => (await db.query(`SELECT id FROM roles WHERE tenant_id = $1 AND key = $2`, [T, key])).rows[0]?.id as string;

      // ── users ──
      const userMap = new Map<string, string>();
      const mfaUsers = new Set(src.rows('user_mfa').filter((m) => Number(m.totp_enabled) === 1).map((m) => m.user as string));
      for (const u of src.rows('users')) {
        const t = tally('users'); t.source++;
        const done = await mapped('users', u.id); if (done) { userMap.set(u.id, done); t.skipped++; continue; }
        if (!u.email) { t.skipped++; t.notes.push(`user ${u.id}: no email — skipped`); continue; }
        const existing = (await db.query(`SELECT id FROM users WHERE lower(email) = lower($1)`, [u.email])).rows[0];
        if (existing) { userMap.set(u.id, existing.id); await record('users', u, 'user', existing.id, 'matched_existing'); t.matched++; t.notes.push(`${u.email}: already exists in Aetherion — linked, not overwritten`); continue; }
        const hash = typeof u.password === 'string' && /^\$2[aby]\$\d\d\$/.test(u.password) ? LEGACY_PREFIX + u.password : null;
        if (!hash) t.notes.push(`${u.email}: no usable password hash — account created locked to password reset`);
        const ins = (await db.query(`INSERT INTO users (tenant_id, email, phone, display_name, password_hash, mfa_required, status, created_at)
            VALUES ($1,$2,$3,$4,$5,$6,'active',coalesce($7, now())) RETURNING id`,
          [T, String(u.email).toLowerCase(), u.phone || null, u.name || String(u.email).split('@')[0], hash ?? `${LEGACY_PREFIX}disabled`, mfaUsers.has(u.id), pbDate(u.created)])).rows[0];
        const role = await roleId(u.role === 'admin' ? 'tenant_admin' : 'staff');
        if (role) await db.query(`INSERT INTO user_roles (user_id, role_id, tenant_id) VALUES ($1,$2,$3)`, [ins.id, role, T]);
        userMap.set(u.id, ins.id); await record('users', u, 'user', ins.id, 'imported'); t.imported++;
      }
      if (mfaUsers.size) tally('user_mfa').notes.push(`${mfaUsers.size} user(s) had TOTP enabled — they now require Aetherion MFA; TOTP secrets were not copied`);
      tally('user_mfa').source = src.rows('user_mfa').length;
      for (const col of ['app_sessions', 'auth_challenges']) { const n = src.rows(col).length; if (n) { const t = tally(col); t.source = n; t.skipped = n; t.notes.push('ephemeral — not migrated; legacy sessions/challenges end at cut-over'); } }

      // ── leads ──
      const leadMap = new Map<string, string>();
      for (const l of src.rows('leads')) {
        const t = tally('leads'); t.source++;
        const done = await mapped('leads', l.id); if (done) { leadMap.set(l.id, done); t.skipped++; continue; }
        const [first, ...rest] = String(l.name ?? '').trim().split(/\s+/);
        const custom = { legacy_pocketbase_id: l.id, legacy_status: l.status ?? null, loan_type: l.loan_type || null, balance_range: l.balance || null,
          employment: l.employment || null, message: l.message || null, contact_consent: Number(l.consent) === 1 };
        const ins = (await db.query(`INSERT INTO leads (tenant_id, business_id, first_name, last_name, email, phone, source, status, custom, created_at, updated_at)
            VALUES ($1,$2,$3,$4,$5,$6,'pocketbase_import',$7,$8,coalesce($9, now()),coalesce($10, now())) RETURNING id`,
          [T, business?.id ?? null, first || '(no name)', rest.join(' '), l.email ? String(l.email).toLowerCase() : null, l.phone || null, STATUS[l.status] ?? 'new', custom, pbDate(l.created), pbDate(l.updated)])).rows[0];
        if (l.notes) await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id, created_at) VALUES ($1,'lead',$2,'note',$3,'system','pocketbase_import',coalesce($4, now()))`, [T, ins.id, String(l.notes), pbDate(l.updated)]);
        if (pbDate(l.follow_up)) await db.query(`INSERT INTO tasks (tenant_id, title, due_at, related_type, related_id, created_by_type, created_by) VALUES ($1,$2,$3,'lead',$4,'system','pocketbase_import')`, [T, `Follow up: ${l.name ?? 'lead'}`, pbDate(l.follow_up), ins.id]);
        await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id) VALUES ($1,'lead',$2,'system',$3,'system','pocketbase_import')`, [T, ins.id, `Imported from PocketBase (record ${l.id}, original status "${l.status ?? '—'}")`]);
        leadMap.set(l.id, ins.id); await record('leads', l, 'lead', ins.id, 'imported'); t.imported++;
      }
      const leadFor = async (pbLead: string | null) => (pbLead ? leadMap.get(pbLead) ?? (await mapped('leads', pbLead)) : undefined);

      // ── legacy agreements (plain body + plaintext token) ──
      for (const a of src.rows('agreements')) {
        const t = tally('agreements'); t.source++;
        if (await mapped('agreements', a.id)) { t.skipped++; continue; }
        const lead = await leadFor(a.lead);
        const { token: _token, ...evidence } = a; // the plaintext signing token is deliberately dropped
        const doc = await storeDocument(db, T, { name: `Legacy agreement — ${a.title ?? a.id}.json`, mime: 'application/json', category: 'legacy_agreement',
          buf: Buffer.from(JSON.stringify({ source: 'pocketbase', collection: 'agreements', record: evidence, imported_at: new Date().toISOString(), note: 'Signing token not imported (invalidated at cut-over).' }, null, 2)),
          related_type: lead ? 'lead' : undefined, related_id: lead, uploaded_by: null });
        if (lead) await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id) VALUES ($1,'lead',$2,'system',$3,'system','pocketbase_import')`,
          [T, lead, `Legacy agreement "${a.title}" imported — status ${a.status}${a.signed_at ? `, signed ${a.signed_at} by ${a.signer_name ?? 'signer'}` : ''}. Evidence stored as encrypted document.`]);
        if (lead && ['draft', 'sent'].includes(a.status)) await db.query(`INSERT INTO tasks (tenant_id, title, related_type, related_id, created_by_type, created_by) VALUES ($1,$2,'lead',$3,'system','pocketbase_import')`,
          [T, `Re-send "${a.title}" through the Agreement Center (legacy link invalidated)`, lead]);
        if (!lead) t.notes.push(`agreement ${a.id}: lead ${a.lead} not found — evidence kept, unlinked`);
        await record('agreements', a, 'document', doc.id, 'imported'); t.imported++;
      }

      // ── agreement center packets + audit events + files ──
      const events = src.rows('agreement_audit_events');
      const packetCol = src.collectionId('agreement_packets');
      for (const p of src.rows('agreement_packets')) {
        const t = tally('agreement_packets'); t.source++;
        if (await mapped('agreement_packets', p.id)) { t.skipped++; continue; }
        const lead = await leadFor(p.lead);
        const own = events.filter((e) => e.agreement === p.id).sort((x, y) => String(x.occurred_at).localeCompare(String(y.occurred_at)));
        const { signer_token_hash: _h, ...packet } = p;
        const doc = await storeDocument(db, T, { name: `Legacy agreement packet — ${p.title ?? p.id}.json`, mime: 'application/json', category: 'legacy_agreement',
          buf: Buffer.from(JSON.stringify({ source: 'pocketbase', collection: 'agreement_packets', record: { ...packet, field_values: json(p.field_values), signature_fields: json(p.signature_fields), signatures: json(p.signatures) },
            audit_events: own.map((e) => ({ ...e, event_data: json(e.event_data) })), imported_at: new Date().toISOString() }, null, 2)),
          related_type: lead ? 'lead' : undefined, related_id: lead, uploaded_by: null });
        for (const field of ['draft_pdf', 'signed_pdf']) {
          const name = p[field]; if (!name) continue;
          const file = o.storageDir && packetCol ? path.join(o.storageDir, packetCol, p.id, name) : null;
          if (file && fs.existsSync(file)) {
            await storeDocument(db, T, { name: `${field === 'signed_pdf' ? 'Signed' : 'Draft'} — ${p.title ?? p.id}.pdf`, mime: 'application/pdf', category: field === 'signed_pdf' ? 'agreement_signed_legacy' : 'agreement_draft_legacy',
              buf: fs.readFileSync(file), related_type: lead ? 'lead' : undefined, related_id: lead, uploaded_by: null });
            tally('files').imported++;
          } else { tally('files').skipped++; tally('files').notes.push(`packet ${p.id}: ${field} "${name}" not found in storage — supply --storage`); }
        }
        if (lead) await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id) VALUES ($1,'lead',$2,'system',$3,'system','pocketbase_import')`,
          [T, lead, `Legacy agreement packet "${p.title}" imported — status ${p.status}, ${own.length} audit event(s) preserved with original hashes.`]);
        await record('agreement_packets', p, 'document', doc.id, 'imported'); t.imported++;
      }
      tally('agreement_audit_events').source = events.length; tally('agreement_audit_events').imported = events.filter((e) => src.rows('agreement_packets').some((p) => p.id === e.agreement)).length;

      const known = new Set(['users', 'leads', 'agreements', 'agreement_packets', 'agreement_audit_events', 'user_mfa', 'app_sessions', 'auth_challenges']);
      const other = [...src.tables].filter((n) => !n.startsWith('_') && !n.startsWith('sqlite_') && !known.has(n) && src.rows(n).length);
      if (other.length) tally('unmapped_collections').notes.push(`Collections with data and no mapping yet (left untouched in PocketBase): ${other.join(', ')}`);

      await db.query(`UPDATE legacy_import_runs SET report = $2, finished_at = now() WHERE id = $1`, [runId, report]);
      await audit(db, { tenantId: T, actorType: o.actorId ? 'user' : 'system', actorId: o.actorId ?? 'pocketbase_import', action: o.dryRun ? 'legacy.pocketbase.dry_run' : 'legacy.pocketbase.imported', targetType: 'import_run', targetId: runId,
        detail: Object.fromEntries(Object.entries(report).map(([k, v]) => [k, { source: v.source, imported: v.imported, matched: v.matched, skipped: v.skipped }])) });
      if (o.dryRun) throw new DryRunRollback();
    });
  } catch (e) { if (!(e instanceof DryRunRollback)) throw e; }
  finally { src.db.close(); }
  return { run_id: runId, dry_run: !!o.dryRun, source_fingerprint: fileFingerprint, report };
}

/** Proves every source record is mapped to a live target and unchanged since import. */
export async function verifyImport(dbPath: string) {
  const src = openSource(dbPath); const problems: string[] = []; let checked = 0;
  const targetTable: Record<string, string> = { user: 'users', lead: 'leads', document: 'documents' };
  try {
    await withPlatform(async (db: Db) => {
      for (const col of ['users', 'leads', 'agreements', 'agreement_packets']) {
        for (const r of src.rows(col)) {
          if (col === 'users' && !r.email) continue;
          checked++;
          const m = (await db.query(`SELECT * FROM legacy_import_map WHERE source = 'pocketbase' AND source_collection = $1 AND source_id = $2`, [col, r.id])).rows[0];
          if (!m) { problems.push(`${col}/${r.id}: not imported`); continue; }
          if (m.source_sha256 !== fingerprint(r)) problems.push(`${col}/${r.id}: source changed since import`);
          const live = await db.query(`SELECT 1 FROM ${targetTable[m.target_type]} WHERE id = $1`, [m.target_id]);
          if (!live.rowCount) problems.push(`${col}/${r.id}: target ${m.target_type} ${m.target_id} missing`);
        }
      }
    });
  } finally { src.db.close(); }
  return { ok: problems.length === 0, checked, problems };
}

export const isLegacyHash = (h: string) => h.startsWith(LEGACY_PREFIX);
export const legacyBcrypt = (h: string) => h.slice(LEGACY_PREFIX.length);
