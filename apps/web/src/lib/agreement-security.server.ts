import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const SIGNING_TOKEN_BYTES = 32;
export const DEFAULT_SIGNING_TTL_HOURS = 168;

export function createSigningToken(): string {
  return randomBytes(SIGNING_TOKEN_BYTES).toString('base64url');
}

export function hashSigningToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function equalHexDigest(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export type AuditEventInput = {
  agreementId: string;
  leadId: string;
  eventType: string;
  actorType: 'employee' | 'signer' | 'system';
  actorId?: string;
  occurredAt: string;
  eventData?: unknown;
  documentSha256?: string;
  previousHash?: string;
};

export function hashAuditEvent(event: AuditEventInput): string {
  const payload = {
    agreementId: event.agreementId,
    leadId: event.leadId,
    eventType: event.eventType,
    actorType: event.actorType,
    actorId: event.actorId ?? '',
    occurredAt: event.occurredAt,
    eventData: event.eventData ?? null,
    documentSha256: event.documentSha256 ?? '',
    previousHash: event.previousHash ?? '',
  };
  return createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');
}

export function verifyAuditChain(events: Array<AuditEventInput & { eventHash: string }>): boolean {
  let previousHash = '';
  for (const event of events) {
    if ((event.previousHash ?? '') !== previousHash) return false;
    const expected = hashAuditEvent({ ...event, previousHash });
    if (!equalHexDigest(expected, event.eventHash)) return false;
    previousHash = event.eventHash;
  }
  return true;
}

export function isSigningRequestActive(input: {
  status: string;
  expiresAt?: string | null;
  revokedAt?: string | null;
  now?: Date;
}): boolean {
  if (input.status !== 'sent' && input.status !== 'viewed' && input.status !== 'awaiting_signature' && input.status !== 'partially_signed') return false;
  if (input.revokedAt) return false;
  if (!input.expiresAt) return false;
  const expiry = Date.parse(input.expiresAt);
  return Number.isFinite(expiry) && expiry > (input.now ?? new Date()).getTime();
}
