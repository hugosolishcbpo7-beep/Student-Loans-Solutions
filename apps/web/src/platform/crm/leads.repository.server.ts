import { withTenantTransaction, type SqlConnectionPool, type TenantTransactionScope } from '../db/tenant-transaction.server.ts';

export const LEAD_STATUSES = ['New', 'Contacted', 'In review', 'Qualified', 'Closed'] as const;
export const LOAN_TYPES = ['Federal', 'Private', 'Both', 'Not sure'] as const;
export const BALANCE_RANGES = [
  'Under $10,000', '$10,000–$25,000', '$25,000–$50,000',
  '$50,000–$100,000', 'Over $100,000', 'Not sure',
] as const;
export type LeadStatus = typeof LEAD_STATUSES[number];
export type LoanType = typeof LOAN_TYPES[number];
export type BalanceRange = typeof BALANCE_RANGES[number];

export type LeadRecord = {
  id: string; tenant_id: string; full_name: string; email: string | null; phone: string | null;
  loan_type: LoanType | null; balance_range: BalanceRange | null; employment: string | null;
  inquiry_message: string | null; consent: boolean; status: LeadStatus; advisor_notes: string | null;
  follow_up_at: Date | null; source: string | null; created_at: Date; updated_at: Date;
};
export type NewLead = {
  fullName: string; email?: string | null; phone?: string | null; loanType?: LoanType | null;
  balanceRange?: BalanceRange | null; employment?: string | null; inquiryMessage?: string | null;
  consent: boolean; consentAt?: Date | null; consentNoticeVersion?: string | null; source?: string | null;
};
export type LeadListOptions = { page?: number; pageSize?: number; status?: LeadStatus; search?: string };

const validateNewLead = (input: NewLead): void => {
  if (!input.fullName.trim() || input.fullName.length > 160) throw new TypeError('A valid lead name is required.');
  if (input.email && (input.email.length > 254 || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(input.email))) {
    throw new TypeError('A valid email address is required.');
  }
  if (input.phone && input.phone.length > 40) throw new TypeError('Phone number is too long.');
  if (input.loanType && !LOAN_TYPES.includes(input.loanType)) throw new TypeError('Unsupported loan type.');
  if (input.balanceRange && !BALANCE_RANGES.includes(input.balanceRange)) throw new TypeError('Unsupported balance range.');
  if (input.consent && !input.consentAt) throw new TypeError('Consent timestamp is required when consent is true.');
};

const leadColumns = 'id, tenant_id, full_name, email, phone, loan_type, balance_range, employment, inquiry_message, consent, status, advisor_notes, follow_up_at, source, created_at, updated_at';

export const listTenantLeads = async (
  pool: SqlConnectionPool, scope: TenantTransactionScope, options: LeadListOptions = {},
): Promise<{ items: LeadRecord[]; total: number; page: number; pageSize: number }> => {
  const page = Number.isInteger(options.page) && (options.page ?? 0) > 0 ? Math.min(options.page!, 10_000) : 1;
  const pageSize = Number.isInteger(options.pageSize) && (options.pageSize ?? 0) > 0 ? Math.min(options.pageSize!, 200) : 30;
  const status = options.status;
  if (status && !LEAD_STATUSES.includes(status)) throw new TypeError('Unsupported lead status.');
  const search = (options.search ?? '').trim().slice(0, 120);
  const offset = (page - 1) * pageSize;
  return withTenantTransaction(pool, scope, async (client) => {
    const parameters: unknown[] = [scope.tenantId];
    let filter = 'tenant_id = $1 AND archived_at IS NULL';
    if (status) { parameters.push(status); filter += ' AND status = $' + parameters.length; }
    if (search) {
      parameters.push('%' + search + '%');
      const p = '$' + parameters.length;
      filter += ' AND (full_name ILIKE ' + p + ' OR email ILIKE ' + p + ' OR phone ILIKE ' + p + ')';
    }
    const count = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM crm.leads WHERE ' + filter, parameters,
    );
    const rows = await client.query<LeadRecord>(
      'SELECT ' + leadColumns + ' FROM crm.leads WHERE ' + filter +
      ' ORDER BY created_at DESC, id LIMIT $' + (parameters.length + 1) + ' OFFSET $' + (parameters.length + 2),
      [...parameters, pageSize, offset],
    );
    return { items: rows.rows, total: Number(count.rows[0]?.count ?? 0), page, pageSize };
  });
};

export const createTenantLead = async (
  pool: SqlConnectionPool, scope: TenantTransactionScope, input: NewLead,
): Promise<LeadRecord> => {
  validateNewLead(input);
  return withTenantTransaction(pool, scope, async (client) => {
    const result = await client.query<LeadRecord>(
      'INSERT INTO crm.leads (tenant_id, full_name, email, phone, loan_type, balance_range, employment, ' +
      'inquiry_message, consent, consent_at, consent_notice_version, source, created_by) ' +
      'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ' + leadColumns,
      [scope.tenantId, input.fullName.trim(), input.email?.trim().toLowerCase() ?? null,
       input.phone?.trim() ?? null, input.loanType ?? null, input.balanceRange ?? null,
       input.employment?.trim() ?? null, input.inquiryMessage?.trim() ?? null, input.consent,
       input.consent ? input.consentAt : null, input.consent ? input.consentNoticeVersion ?? null : null,
       input.source ?? null, scope.actorId],
    );
    if (!result.rows[0]) throw new Error('Lead insert completed without returning a record.');
    return result.rows[0];
  });
};