import { randomBytes } from 'node:crypto';
import type { RecordModel } from 'pocketbase';
import { apiError, json, readJsonBody, withApi } from '@/lib/api.server';
import { getActiveSession, validateCsrf, assertSameOrigin } from '@/lib/auth-session.server';
import { pocketbaseAdmin } from '@/lib/pocketbase-client.server';

type Body = {
  resource?: string; operation?: string; id?: string; leadId?: string;
  page?: number; perPage?: number; sort?: string; search?: string; status?: string;
  data?: Record<string, unknown>;
};
const noStore = { headers: { 'Cache-Control': 'no-store' } };
const leadStatuses = ['New', 'Contacted', 'In review', 'Qualified', 'Closed'];
const loanTypes = ['Federal', 'Private', 'Both', 'Not sure'];
const balances = ['Under $10,000', '$10,000–$25,000', '$25,000–$50,000', '$50,000–$100,000', 'Over $100,000', 'Not sure'];
const agreementStatuses = ['draft', 'sent', 'signed', 'declined', 'voided'];
const leadFields = ['id','created','updated','name','email','phone','loan_type','balance','employment','message','consent','status','notes','follow_up'];
const agreementFields = ['id','created','updated','title','body','lead','status','token','created_by','sent_at','viewed_at','signed_at','signer_name','signer_consent'];
const pick = (record: RecordModel, fields: string[]) => Object.fromEntries(fields.map(field => [field, record[field] ?? null]));

const requireCrmAdmin = async (request: Request) => {
  const active = await getActiveSession(request);
  if (!active) return { error: apiError(401, 'Authentication required.') } as const;
  if (String(active.user.role || '') !== 'admin') return { error: apiError(403, 'CRM administrator permission required.') } as const;
  if (active.user.status === 'disabled' || active.user.active === false) return { error: apiError(403, 'Account is disabled.') } as const;
  return { active } as const;
};
const requireCsrf = (request: Request, session: RecordModel) =>
  assertSameOrigin(request) && validateCsrf(request, session);
const safePage = (value: unknown, fallback: number, max: number) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, max) : fallback;
};
const safeSearch = (value: unknown) => String(value || '').trim().slice(0, 120);
const csvCell = (value: unknown) => {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = \`'\${text}\`;
  return \`"\${text.replaceAll('"', '""')}"\`;
};
const getLead = async (id: string) => {
  if (!/^[A-Za-z0-9]{10,20}$/.test(id)) return null;
  try { return await pocketbaseAdmin.getRecord<RecordModel>('leads', id); } catch { return null; }
};
const getAgreement = async (id: string) => {
  if (!/^[A-Za-z0-9]{10,20}$/.test(id)) return null;
  try { return await pocketbaseAdmin.getRecord<RecordModel>('agreements', id); } catch { return null; }
};
const listLeads = async (body: Body) => {
  const page = safePage(body.page, 1, 10000);
  const perPage = safePage(body.perPage, 30, 200);
  const sortOptions = new Set(['-created','created','name','-name','status','-status','follow_up','-follow_up']);
  const sort = sortOptions.has(String(body.sort)) ? String(body.sort) : '-created';
  const clauses: string[] = [];
  const params: Record<string, unknown> = {};
  if (body.status && leadStatuses.includes(body.status)) { clauses.push('status = {:status}'); params.status = body.status; }
  const search = safeSearch(body.search);
  if (search) { clauses.push('(name ~ {:search} || email ~ {:search} || phone ~ {:search})'); params.search = search; }
  const filter = clauses.length ? pocketbaseAdmin.filter(clauses.join(' && '), params) : '';
  const result = await pocketbaseAdmin.listRecords<RecordModel>('leads', { page, perPage, sort, ...(filter ? { filter } : {}) });
  return { items: result.items.map(item => pick(item, leadFields)), page: result.page, perPage: result.perPage, totalItems: result.totalItems, totalPages: result.totalPages };
};
const listAgreements = async (body: Body) => {
  const leadId = String(body.leadId || '');
  if (!await getLead(leadId)) return null;
  const page = safePage(body.page, 1, 10000);
  const perPage = safePage(body.perPage, 30, 200);
  const sort = ['-created','created','title','-title','status','-status'].includes(String(body.sort)) ? String(body.sort) : '-created';
  const clauses = ['lead = {:lead}'];
  const params: Record<string, unknown> = { lead: leadId };
  if (body.status && agreementStatuses.includes(body.status)) { clauses.push('status = {:status}'); params.status = body.status; }
  const search = safeSearch(body.search);
  if (search) { clauses.push('title ~ {:search}'); params.search = search; }
  const result = await pocketbaseAdmin.listRecords<RecordModel>('agreements', {
    page, perPage, sort, filter: pocketbaseAdmin.filter(clauses.join(' && '), params),
  });
  return { items: result.items.map(item => pick(item, agreementFields)), page: result.page, perPage: result.perPage, totalItems: result.totalItems, totalPages: result.totalPages };
};

export const action = withApi(async ({ request }) => {
  if (request.method !== 'POST') return apiError(405, 'Method not allowed.');
  if (!assertSameOrigin(request)) return apiError(403, 'Request origin rejected.');
  let body: Body;
  try { body = await readJsonBody<Body>(request); } catch { return apiError(400, 'Invalid request.'); }
  const authorization = await requireCrmAdmin(request);
  if ('error' in authorization) return authorization.error;
  const { active } = authorization;
  const resource = body.resource;
  const operation = body.operation;
  if (!['leads','agreements'].includes(String(resource))) return apiError(400, 'Unknown CRM resource.');
  const mutating = ['create','update','delete'].includes(String(operation));
  if (mutating && !requireCsrf(request, active.session)) return apiError(403, 'Security validation failed.');

  if (resource === 'leads') {
    if (operation === 'list') return json(await listLeads(body), noStore);
    if (operation === 'get') {
      const lead = await getLead(String(body.id || ''));
      return lead ? json({ item: pick(lead, leadFields) }, noStore) : apiError(404, 'Inquiry not found.');
    }
    if (operation === 'export') {
      const first = await listLeads({ ...body, page: 1, perPage: 200 });
      if (first.totalItems > 5000) return apiError(413, 'Narrow the export filters to 5,000 inquiries or fewer.');
      const all = [...first.items];
      for (let p = 2; p <= first.totalPages; p += 1) {
        const next = await listLeads({ ...body, page: p, perPage: 200 });
        all.push(...next.items);
      }
      const columns = ['name','email','phone','loan_type','balance','employment','status','follow_up','notes','created'];
      const csv = [columns.join(','), ...all.map(record => columns.map(column => csvCell(record[column])).join(','))].join('\r\n');
      return json({ csv, count: all.length }, noStore);
    }
    if (operation === 'create') {
      const data = body.data || {};
      const name = String(data.name || '').trim();
      const email = String(data.email || '').trim().toLowerCase();
      const phone = String(data.phone || '').trim();
      const loanType = String(data.loan_type || '');
      const balance = String(data.balance || '');
      const consent = data.consent === true;
      if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
          phone.length > 40 || (loanType && !loanTypes.includes(loanType)) || (balance && !balances.includes(balance))) {
        return apiError(422, 'Check the inquiry details and try again.');
      }
      const record = await pocketbaseAdmin.createRecord<RecordModel>('leads', {
        name, email, phone, loan_type: loanType, balance, consent, status: 'New', notes: '', follow_up: '',
      });
      return json({ item: pick(record, leadFields) }, { status: 201 });
    }
    if (operation === 'update') {
      const id = String(body.id || '');
      const current = await getLead(id);
      if (!current) return apiError(404, 'Inquiry not found.');
      const data = body.data || {};
      const allowed = new Set(['status','notes','follow_up']);
      if (Object.keys(data).some(key => !allowed.has(key))) return apiError(400, 'One or more inquiry fields cannot be changed.');
      const patch: Record<string, unknown> = {};
      if (data.status !== undefined) {
        if (!leadStatuses.includes(String(data.status))) return apiError(422, 'Invalid inquiry status.');
        patch.status = data.status;
      }
      if (data.notes !== undefined) {
        if (typeof data.notes !== 'string' || data.notes.length > 10000) return apiError(422, 'Invalid advisor notes.');
        patch.notes = data.notes;
      }
      if (data.follow_up !== undefined) {
        const date = String(data.follow_up || '');
        if (date && !Number.isFinite(Date.parse(date))) return apiError(422, 'Invalid follow-up date.');
        patch.follow_up = date;
      }
      const record = await pocketbaseAdmin.updateRecord<RecordModel>('leads', id, patch);
      return json({ item: pick(record, leadFields) }, noStore);
    }
    if (operation === 'delete') {
      const id = String(body.id || '');
      if (!await getLead(id)) return apiError(404, 'Inquiry not found.');
      const linked = await pocketbaseAdmin.listRecords<RecordModel>('agreements', {
        page: 1, perPage: 1, filter: pocketbaseAdmin.filter('lead = {:lead}', { lead: id }),
      });
      if (linked.totalItems > 0) return apiError(409, 'This inquiry has agreements. Preserve the documents before deleting the inquiry.');
      await pocketbaseAdmin.deleteRecord('leads', id);
      return json({ ok: true }, noStore);
    }
  }

  if (resource === 'agreements') {
    if (operation === 'list') {
      const result = await listAgreements(body);
      return result ? json(result, noStore) : apiError(404, 'Inquiry not found.');
    }
    if (operation === 'get') {
      const agreement = await getAgreement(String(body.id || ''));
      if (!agreement || !await getLead(String(agreement.lead || ''))) return apiError(404, 'Document not found.');
      return json({ item: pick(agreement, agreementFields) }, noStore);
    }
    if (operation === 'create') {
      const data = body.data || {};
      const leadId = String(data.lead || body.leadId || '');
      if (!await getLead(leadId)) return apiError(404, 'Inquiry not found.');
      const title = String(data.title || '').trim();
      const content = String(data.body || '').trim();
      if (!title || title.length > 200 || !content || content.length > 50000) return apiError(422, 'A valid title and document body are required.');
      const send = data.status === 'sent';
      const record = await pocketbaseAdmin.createRecord<RecordModel>('agreements', {
        title, body: content, lead: leadId, status: send ? 'sent' : 'draft',
        token: randomBytes(32).toString('hex'), created_by: active.user.id,
        sent_at: send ? new Date().toISOString() : '',
      });
      return json({ item: pick(record, agreementFields) }, { status: 201 });
    }
    if (operation === 'update') {
      const agreement = await getAgreement(String(body.id || ''));
      if (!agreement || !await getLead(String(agreement.lead || ''))) return apiError(404, 'Document not found.');
      const requested = String(body.data?.status || '');
      let status: string;
      if (agreement.status === 'draft' && requested === 'sent') status = 'sent';
      else if (agreement.status === 'sent' && requested === 'voided') status = 'voided';
      else return apiError(409, 'This document cannot make that status transition.');
      const record = await pocketbaseAdmin.updateRecord<RecordModel>('agreements', agreement.id, {
        status, ...(status === 'sent' ? { sent_at: new Date().toISOString() } : {}),
      });
      return json({ item: pick(record, agreementFields) }, noStore);
    }
    if (operation === 'delete') {
      const agreement = await getAgreement(String(body.id || ''));
      if (!agreement || !await getLead(String(agreement.lead || ''))) return apiError(404, 'Document not found.');
      if (!['draft','sent'].includes(String(agreement.status))) return apiError(409, 'Signed, declined, or voided documents cannot be deleted.');
      await pocketbaseAdmin.deleteRecord('agreements', agreement.id);
      return json({ ok: true }, noStore);
    }
  }
  return apiError(400, 'Unsupported CRM operation.');
});
