import type { Db } from '../db/pool.js';
import { bus } from '../events/bus.js';

export interface AuditEntry {
  tenantId: string | null;
  actorType: 'user' | 'agent' | 'system' | 'workflow';
  actorId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: Record<string, unknown>;
}

/** Appends to the tamper-evident chain (hash computed inside PostgreSQL). Same transaction as the action. */
export async function audit(db: Db, e: AuditEntry): Promise<number> {
  const r = await db.query('SELECT audit_append($1,$2,$3,$4,$5,$6,$7) AS seq', [
    e.tenantId, e.actorType, e.actorId ?? null, e.action, e.targetType ?? null, e.targetId ?? null, JSON.stringify(redact(e.detail ?? {})),
  ]);
  return Number(r.rows[0].seq);
}

export async function securityEvent(db: Db, tenantId: string | null, kind: string, severity: 'info' | 'warning' | 'critical', detail: Record<string, unknown> = {}) {
  await db.query('INSERT INTO security_events (tenant_id, kind, severity, detail) VALUES ($1,$2,$3,$4)', [tenantId, kind, severity, JSON.stringify(redact(detail))]);
  bus.publish({ tenantId, type: 'security.event', payload: { kind, severity } });
}

const SENSITIVE = /pass(word)?|pin|token|secret|ssn|card|account_number/i;
export function redact<T>(v: T): T {
  if (Array.isArray(v)) return v.map(redact) as T;
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, SENSITIVE.test(k) ? '[REDACTED]' : redact(x)])) as T;
  }
  return v;
}
