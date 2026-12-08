import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { api, download, when, ApiError } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, PageHeader, Panel, statusTone, useLoad } from '../components/ui';
import { useSearchParams } from 'react-router-dom';
import { agreementTone, deliveryText } from '../agreementStatus';

const TemplateBuilder = lazy(() => import('./TemplateBuilder'));
const FILE_TYPE_LABEL: Record<string, string> = { general: 'General', student_loan: 'Student Loan', debt_settlement: 'Debt Settlement', mca_financing: 'MCA Financing',
  mca_debt_resolution: 'MCA Debt Resolution', auto_refinance: 'Auto Refinance', medical_bills: 'Medical Bills', personal_loan: 'Personal Loan', debt_validation: 'Debt Validation' };

/** "Used for" (super admin): the client file types and campaigns whose Docs tab uses this template by default. A client's
 *  campaign wins over its file type; with no match the Service Agreement is used, and staff can always pick another. */
function UsageEditor({ t, campaigns, onClose, onSaved }: { t: any; campaigns: any[]; onClose: () => void; onSaved: () => void }) {
  const [ft, setFt] = useState<string[]>(t.file_types ?? []); const [cs, setCs] = useState<string[]>(t.campaign_ids ?? []);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  const flip = (list: string[], set: (v: string[]) => void, v: string, on: boolean) => set(on ? [...list, v] : list.filter((x) => x !== v));
  const save = async () => { setBusy(true); setErr(null); try { await api(`/agreements/templates/${t.id}/usage`, { method: 'PUT', body: { file_types: ft, campaign_ids: cs } }); onSaved(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  return <div className="pdf-modal tabs-editor" role="dialog" aria-modal="true" aria-label={`Used for — ${t.name}`}>
    <div className="row between wrap"><b>Used for — {t.name} v{t.version}</b><span className="row"><button className="btn btn-gold" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button><button className="btn" onClick={onClose}>Close</button></span></div>
    <p className="small muted">The Docs tab of a client in one of these campaigns, or with one of these file types, uses this document by default. Staff can still choose another approved document.</p>
    <ErrorNote error={err} />
    <h4>File types</h4><div className="row wrap">{Object.entries(FILE_TYPE_LABEL).map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={ft.includes(k)} onChange={(e) => flip(ft, setFt, k, e.target.checked)} /> {l}</label>)}</div>
    <h4>Campaigns</h4>{campaigns.length === 0 ? <p className="muted small">No campaigns yet (E-Marketing → Campaigns).</p>
      : <div className="row wrap">{campaigns.map((c: any) => <label key={c.id} className="check"><input type="checkbox" checked={cs.includes(c.id)} onChange={(e) => flip(cs, setCs, c.id, e.target.checked)} /> {c.name}{c.business_name ? <small className="muted"> · {c.business_name}</small> : null}</label>)}</div>}
  </div>;
}
const LANG: Record<string, string> = { en: 'English', es: 'Español' };

const GROUPS: [string, (k: string) => boolean][] = [
  ['Client', (k) => /^(client_id|client_full_name|agreement_date|street_address|primary_phone|alternate_phone|client_email|representative_name|case_id|transaction_date)$/.test(k)],
  ['Federal loan summary', (k) => /^(new_program|estimated_|loan_status|number_of_loans|pslf_candidate)/.test(k)],
  ['Required paperwork', (k) => /^(client_ssn|client_dob|dl_id_state|fsa_username|employer|family_size|marital_status|tax_filing_status|income_documentation|annual_income)/.test(k)],
  ['References', (k) => k.startsWith('reference')],
  ['Fees', (k) => /fee/.test(k)],
];

async function pdfBlobUrl(path: string) {
  const tenant = document.querySelector<HTMLSelectElement>('.tenant-select select')?.value;
  const r = await fetch(`/api${path}`, { headers: tenant ? { 'x-aetherion-tenant': tenant } : {} });
  if (!r.ok) throw new ApiError(r.status, 'pdf', `Could not load PDF (HTTP ${r.status})`);
  return URL.createObjectURL(await r.blob());
}

export default function Agreements() {
  const { can } = useApp();
  const templates = useLoad(() => api('/agreements/templates'));
  const packets = useLoad(() => api('/agreements/packets'));
  const [creating, setCreating] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // Opened from a client file (/agreements?lead=…): go straight to the prefilled Service Agreement for that client.
  const [params, setParams] = useSearchParams(); const leadParam = params.get('lead') ?? '';
  useEffect(() => {
    if (!leadParam || creating || !templates.data) return;
    const tpl = templates.data.find((t: any) => t.status === 'approved' && /student loan/i.test(t.name)) ?? templates.data.find((t: any) => t.status === 'approved');
    if (tpl) setCreating(tpl.id);
  }, [leadParam, templates.data, creating]);
  const [pdf, setPdf] = useState<string | null>(null); const [err, setErr] = useState<unknown>(null);
  const showPdf = (path: string) => pdfBlobUrl(path).then(setPdf).catch(setErr);
  // The open template is part of the address, so a page reload (or an app update) reopens the builder where you were.
  const building = params.get('builder');
  const setBuilding = (id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('builder', id); else n.delete('builder'); return n; });
  const [uploading, setUploading] = useState(false); const [showRetired, setShowRetired] = useState(false);
  // "Used for": which client file types and campaigns use a template by default in their Docs tab
  const campaigns = useLoad<any[]>(() => api<any[]>('/marketing/campaigns').catch(() => []));
  const campaignName = (id: string) => (campaigns.data ?? []).find((c: any) => c.id === id)?.name ?? 'campaign';
  const [usage, setUsage] = useState<any>(null);
  const act = async (fn: () => Promise<any>) => { setErr(null); try { await fn(); templates.reload(); } catch (e) { setErr(e); } };
  const newVersion = (t: any) => act(async () => { const n = await api('/agreements/templates', { body: { name: t.name, language: t.language ?? 'en', doc_type: t.doc_type ?? 'service_agreement', from_template_id: t.id } }); setBuilding(n.id); });
  if (building) return <Suspense fallback={<p className="muted">Loading the template builder…</p>}><TemplateBuilder templateId={building} onClose={() => { setBuilding(null); templates.reload(); }} /></Suspense>;
  const visible = (templates.data ?? []).filter((t: any) => showRetired || t.status !== 'retired');
  return (
    <div>
      {usage && <UsageEditor t={usage} campaigns={campaigns.data ?? []} onClose={() => setUsage(null)} onSaved={() => { setUsage(null); templates.reload(); }} />}
      <PageHeader glyph="agreement" title="Agreement Center" subtitle="Native e-signature: approved templates, frozen packets, one-time links, per-signature consent and a hash-chained audit trail" />
      <ErrorNote error={err} />
      <Panel title="Templates" actions={<span className="row">
        {(templates.data ?? []).some((t: any) => t.status === 'retired') && <label className="check small"><input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired</label>}
        {can('agreements.template') && <button className="btn sm btn-gold" onClick={() => setUploading(!uploading)}>Upload template</button>}</span>}>
        <p className="muted small">Upload any PDF (for example the Spanish service agreement), place CRM fields and signatures on its pages, preview it with a client, and approve it. Approved templates appear in every client's Docs tab. Retired versions cannot start new agreements; agreements already created from them keep their original document.</p>
        {uploading && <UploadTemplate templates={templates.data ?? []} onDone={(id) => { setUploading(false); templates.reload(); if (id) setBuilding(id); }} />}
        {visible.length === 0 ? <Empty>No templates.</Empty> : <div className="table-scroll"><table className="table"><thead><tr><th>Template</th><th>Language</th><th>Status</th><th>Signatures</th><th>Fields</th><th>Source SHA-256</th><th>Agreements</th><th /></tr></thead>
          <tbody>{visible.map((t: any) => <tr key={t.id}><td><b>{t.name}</b><br /><small className="muted">{t.key} · v{t.version}{t.business_name ? ` · ${t.business_name}` : ''}{t.doc_type === 'other' ? ' · other document' : ''}</small>
            <br /><small className="muted">Used for: {[...(t.file_types ?? []).map((k: string) => FILE_TYPE_LABEL[k] ?? k), ...(t.campaign_ids ?? []).map((id: string) => campaignName(id))].join(', ') || 'any file (chosen by hand)'}</small>
            {can('agreements.template') && t.status !== 'retired' && <> <button className="btn-link" onClick={() => setUsage(t)}>change</button></>}</td>
            <td>{LANG[t.language] ?? t.language}</td><td><Badge tone={t.status === 'approved' ? 'ok' : t.status === 'draft' ? 'warn' : 'muted'}>{t.status}</Badge></td>
            <td>{t.signature_points}</td><td>{t.merge_fields}</td><td><code>{t.source_sha256.slice(0, 16)}…</code></td><td>{t.packets}</td>
            <td className="row wrap"><button className="btn sm" onClick={() => showPdf(`/agreements/templates/${t.id}/source.pdf`)}>View PDF</button>
              <button className="btn sm" onClick={() => setBuilding(t.id)}>{t.status === 'draft' && can('agreements.template') ? 'Edit fields' : 'View fields'}</button>
              {can('agreements.template') && t.status === 'approved' && <button className="btn sm" onClick={() => newVersion(t)}>New version</button>}
              {can('agreements.template') && t.status === 'approved' && <button className="btn sm btn-ghost" onClick={() => { if (window.confirm(`Retire “${t.name}” v${t.version}? It can no longer start new agreements.`)) act(() => api(`/agreements/templates/${t.id}/retire`, { body: {} })); }}>Retire</button>}
              {can('agreements.template') && (t.status === 'draft' || (t.status === 'retired' && !t.packets)) && <button className="btn sm btn-ghost" onClick={() => { if (window.confirm(`Delete “${t.name}” v${t.version} and its PDF? This cannot be undone.`)) act(() => api(`/agreements/templates/${t.id}`, { method: 'DELETE' })); }}>Delete</button>}
              {can('agreements.send') && t.status === 'approved' && <button className="btn sm btn-gold" onClick={() => setCreating(t.id)}>Prepare agreement</button>}</td></tr>)}</tbody></table></div>}
      </Panel>
      {creating && <PacketForm templateId={creating} initialLead={leadParam} onDone={(id) => { setCreating(null); if (leadParam) setParams({}, { replace: true }); packets.reload(); if (id) setOpen(id); }} />}
      <Panel title="Agreements">
        {packets.data?.length === 0 ? <Empty>No agreements prepared yet.</Empty> : <table className="table"><thead><tr><th>Agreement</th><th>Status</th><th>Signers</th><th>Created</th><th>Completed</th></tr></thead>
          <tbody>{packets.data?.map((p: any) => <tr key={p.id} className="clickable" onClick={() => setOpen(p.id)}><td>{p.title}<br /><small className="muted">{p.template_name} v{p.template_version}</small></td>
            <td><Badge tone={statusTone(p.status === 'completed' ? 'succeeded' : ['voided', 'declined'].includes(p.status) ? 'failed' : p.status === 'expired' ? 'cancelled' : 'pending')}>{p.status}</Badge></td>
            <td>{p.signers?.map((s: any) => <span key={s.role} className="chip">{s.role}: {s.name} <Badge tone={s.status === 'signed' ? 'ok' : 'warn'}>{s.status}</Badge></span>)}</td>
            <td>{when(p.created_at)}</td><td>{when(p.completed_at)}</td></tr>)}</tbody></table>}
      </Panel>
      {open && <PacketDrawer id={open} onClose={() => { setOpen(null); packets.reload(); }} showPdf={showPdf} />}
      {pdf && <div className="pdf-modal" role="dialog" aria-modal="true" aria-label="Agreement document"><div className="row between"><b>Document</b><button className="btn" onClick={() => { URL.revokeObjectURL(pdf); setPdf(null); }}>Close</button></div><iframe title="Agreement PDF" src={pdf} /></div>}
    </div>
  );
}

/** Upload a PDF as a new template (or a new version of one) and open it in the template builder. */
function UploadTemplate({ templates, onDone }: { templates: any[]; onDone: (id?: string) => void }) {
  const [f, setF] = useState({ name: '', language: 'en', doc_type: 'service_agreement', key: '', copy: '' }); const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const keys = [...new Map(templates.map((t: any) => [t.key, t])).values()];
  const submit = async () => {
    if (!file) return; setErr(null); setBusy(true);
    try {
      if (file.size > 10_000_000) throw new ApiError(400, 'too_large', 'The PDF must be 10 MB or smaller');
      const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
      const t = await api('/agreements/templates', { body: { name: f.name.trim(), language: f.language, doc_type: f.doc_type, pdf_base64: b64, ...(f.key ? { key: f.key } : {}), ...(f.copy ? { copy_fields_from: f.copy } : {}) } });
      onDone(t.id);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return <div className="note"><h4>Upload template</h4><div className="form-grid">
    <Field label="Name *"><input aria-label="Template name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Contrato de Servicios — Student Loans Solutions" /></Field>
    <Field label="PDF *"><input type="file" accept="application/pdf,.pdf" aria-label="Template PDF" onChange={(e) => { const x = e.target.files?.[0] ?? null; setFile(x); if (x && !f.name) setF({ ...f, name: x.name.replace(/\.pdf$/i, '') }); }} /></Field>
    <Field label="Language"><select aria-label="Language" value={f.language} onChange={(e) => setF({ ...f, language: e.target.value })}><option value="en">English</option><option value="es">Español</option></select></Field>
    <Field label="Type"><select aria-label="Document type" value={f.doc_type} onChange={(e) => setF({ ...f, doc_type: e.target.value })}><option value="service_agreement">Service agreement</option><option value="other">Other document</option></select></Field>
    <Field label="New version of" hint="Leave empty for a new document. A new version replaces the old one when you approve it."><select aria-label="New version of" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })}><option value="">— new document —</option>{keys.map((t: any) => <option key={t.key} value={t.key}>{t.name}</option>)}</select></Field>
    <Field label="Copy field positions from" hint="Useful when the new PDF has the same layout (e.g. a translation)."><select aria-label="Copy field positions from" value={f.copy} onChange={(e) => setF({ ...f, copy: e.target.value })}><option value="">— start empty —</option>{templates.map((t: any) => <option key={t.id} value={t.id}>{t.name} v{t.version} ({t.status})</option>)}</select></Field>
  </div><ErrorNote error={err} />
    <div className="row"><button className="btn btn-gold" disabled={!file || f.name.trim().length < 3 || busy} onClick={submit}>{busy ? 'Uploading…' : 'Upload and place fields'}</button><button className="btn btn-ghost" onClick={() => onDone()}>Cancel</button></div></div>;
}

function PacketForm({ templateId, initialLead = '', onDone }: { templateId: string; initialLead?: string; onDone: (id?: string) => void }) {
  const t = useLoad(() => api(`/agreements/templates/${templateId}`), [templateId]);
  const leads = useLoad(() => api('/crm/leads?limit=200'));
  const [values, setValues] = useState<Record<string, string>>({ agreement_date: new Date().toISOString().slice(0, 10), transaction_date: new Date().toISOString().slice(0, 10), monthly_assurance_fee: '30.00' });
  const [client, setClient] = useState({ name: '', email: '', phone: '' }); const [leadId, setLeadId] = useState(initialLead);
  const [drafts, setDrafts] = useState<{ date: string; amount: string }[]>([]); const [err, setErr] = useState<any>(null);
  const def = t.data?.definition;
  const fields = useMemo(() => def?.merge_fields ?? [], [def]);
  useEffect(() => { if (!leadId) return; const l = leads.data?.find((x: any) => x.id === leadId); if (!l) return;
    const name = `${l.first_name} ${l.last_name}`.trim(); setClient({ name, email: l.email ?? '', phone: l.phone ?? '' });
    setValues((v) => ({ ...v, client_full_name: name, client_email: l.email ?? '', primary_phone: l.phone ?? '' })); }, [leadId, leads.data]);
  const bound = !!leadId;   // linked to a client record: identity comes from the record (the server enforces this too)
  const set = (k: string, v: string) => { if (bound && (k === 'client_full_name' || k === 'client_email')) return; setValues({ ...values, [k]: v }); if (k === 'client_full_name') setClient({ ...client, name: v }); if (k === 'client_email') setClient({ ...client, email: v }); };
  const submit = async () => {
    setErr(null);
    try { const p = await api('/agreements/packets', { body: { template_id: templateId, lead_id: leadId || undefined, values, draft_schedule: drafts.filter((d) => d.date && d.amount), client: { name: client.name, email: client.email || undefined, phone: client.phone || undefined } } }); onDone(p.id); }
    catch (e) { setErr(e); }
  };
  if (!def) return <Panel title="Prepare agreement"><p className="muted">Loading template…</p></Panel>;
  const errs = (err?.details && typeof err.details === 'object') ? err.details : {};
  return (
    <Panel title={`Prepare agreement — ${t.data.name} v${t.data.version}`} actions={<button className="btn btn-ghost sm" onClick={() => onDone()}>Cancel</button>}>
      <div className="note">Not collected by design: {def.excluded_fields.map((x: any) => x.label).join('; ')}. {def.excluded_fields[0]?.reason}</div>
      <div className="row wrap"><Field label="Link to CRM lead (optional)"><select aria-label="Lead" value={leadId} onChange={(e) => setLeadId(e.target.value)}><option value="">—</option>{leads.data?.map((l: any) => <option key={l.id} value={l.id}>{l.first_name} {l.last_name} {l.email ? `· ${l.email}` : ''}</option>)}</select></Field></div>
      {GROUPS.map(([g, test]) => <div key={g}><h4>{g}</h4><div className="form-grid">
        {fields.filter((f: any) => test(f.key)).map((f: any) => <label key={f.key} className={`field ${errs[f.key] ? 'invalid' : ''}`}>
          <span>{f.label}{f.required && ' *'}{f.sensitive && <Badge tone="warn">encrypted</Badge>}</span>
          <input readOnly={bound && (f.key === 'client_full_name' || f.key === 'client_email')} type={f.type === 'date' ? 'date' : f.type === 'email' ? 'email' : f.sensitive && f.type === 'ssn' ? 'password' : 'text'} autoComplete="off" placeholder={f.type === 'ssn' ? '123-45-6789' : f.type === 'currency' ? '0.00' : f.type === 'yesno' ? 'Yes / No' : ''} value={values[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)} />
          {errs[f.key] && <small className="err">{errs[f.key]}</small>}</label>)}
      </div></div>)}
      <h4>Draft schedule (Exhibit A, up to 24)</h4>
      {drafts.map((d, i) => <div key={i} className="row"><span className="muted">{i + 1}.</span><input type="date" value={d.date} onChange={(e) => { const x = [...drafts]; x[i] = { ...d, date: e.target.value }; setDrafts(x); }} /><input placeholder="Amount 0.00" value={d.amount} onChange={(e) => { const x = [...drafts]; x[i] = { ...d, amount: e.target.value }; setDrafts(x); }} /><button className="btn btn-ghost sm" onClick={() => setDrafts(drafts.filter((_, j) => j !== i))}>×</button></div>)}
      {drafts.length < 24 && <button className="btn sm" onClick={() => setDrafts([...drafts, { date: '', amount: '' }])}>+ Draft</button>}
      <h4>Client signer</h4>
      {bound && <p className="note small">Bound to the selected client record: the signer's name and email are taken from that record and cannot be changed here. Correct them on the client file if they are wrong.</p>}
      <div className="form-grid"><Field label="Signer name (must match signature)"><input readOnly={bound} value={client.name} onChange={(e) => setClient({ ...client, name: e.target.value })} /></Field>
        <Field label="Email (the signing link is sent here)"><input readOnly={bound} value={client.email} onChange={(e) => setClient({ ...client, email: e.target.value })} /></Field><Field label="Mobile"><input value={client.phone} onChange={(e) => setClient({ ...client, phone: e.target.value })} /></Field></div>
      <ErrorNote error={err && !Object.keys(errs).length ? err : err ? { message: err.message } : null} />
      <button className="btn btn-gold" onClick={submit} disabled={!client.name}>Create frozen packet</button>
    </Panel>
  );
}

function PacketDrawer({ id, onClose, showPdf }: { id: string; onClose: () => void; showPdf: (p: string) => void }) {
  const { me, can } = useApp();
  const d = useLoad(() => api(`/agreements/packets/${id}`), [id]);
  const [link, setLink] = useState<any>(null); const [err, setErr] = useState<unknown>(null); const [sigName, setSigName] = useState(me?.user.display_name ?? '');
  const act = async (fn: () => Promise<any>) => { setErr(null); try { await fn(); d.reload(); } catch (e) { setErr(e); } };
  if (!d.data) return <div className="drawer" role="dialog" aria-label="Agreement"><p>Loading…</p></div>;
  const { packet, signers, marks, events, chain, definition, deliveries = [], client_record: rec } = d.data;
  const company = signers.find((s: any) => s.role === 'company');
  const clientSigned = signers.find((s: any) => s.role === 'client')?.signed_at;
  return (
    <div className="drawer wide" role="dialog" aria-label="Agreement">
      <div className="row between"><h2>{packet.title}</h2><button className="btn btn-ghost" onClick={onClose}>Close</button></div>
      <div className="row wrap"><Badge tone={packet.status === 'completed' ? 'ok' : packet.status === 'voided' ? 'bad' : 'warn'}>{packet.status}</Badge>
        <Badge tone={chain.ok ? 'ok' : 'bad'}>{chain.ok ? `event chain intact (${chain.checked})` : `CHAIN BROKEN at #${chain.first_broken}`}</Badge>
        {rec && <span className="small">Client record <a href={`/crm/clients/${rec.id}`}>{rec.first_name} {rec.last_name}</a>: <Badge tone={agreementTone(rec.agreement_status)}>{rec.agreement_status_label ?? '—'}</Badge></span>}</div>
      {packet.status === 'declined' && <p className="note">Declined by the client {when(packet.declined_at)}{packet.decline_reason ? ` — “${packet.decline_reason}”` : ''}.</p>}
      <p className="muted small">Snapshot {packet.snapshot_sha256.slice(0, 24)}… {packet.signed_sha256 && <>· Signed PDF {packet.signed_sha256.slice(0, 24)}…</>}</p>
      <ErrorNote error={err} />
      <div className="row wrap">
        <button className="btn" onClick={() => showPdf(`/agreements/packets/${id}/preview.pdf`)}>Preview prefilled</button>
        {packet.status === 'completed' && <button className="btn btn-gold" onClick={() => download(`/agreements/packets/${id}/signed.pdf`, `${packet.title} - signed.pdf`).catch(setErr)}>Download signed PDF</button>}
        {can('agreements.send') && ['draft', 'sent', 'viewed'].includes(packet.status) && <button className="btn btn-gold" onClick={() => act(async () => setLink(await api(`/agreements/packets/${id}/send`, { body: {} })))}>{packet.status === 'draft' ? 'Issue signing link' : 'Re-issue link'}</button>}
        {can('agreements.send') && !['completed', 'voided'].includes(packet.status) && <button className="btn btn-ghost" onClick={() => { const r = prompt('Reason for voiding'); if (r) act(() => api(`/agreements/packets/${id}/void`, { body: { reason: r } })); }}>Void</button>}
      </div>
      {link && <div className="note"><b>One-time signing link issued</b> (expires in {link.expires_in_days} days)<br />
        {link.delivery === 'queued_external'
          ? <small>Emailing it to <b>{link.recipient}</b> now — the delivery result appears below.</small>
          : <><small className="muted">Email delivery is not configured on this installation, so nothing was sent. Give this link to the client through an approved channel:</small><br /><code className="selectable">{link.signing_link}</code><br />
            <button className="btn sm" onClick={() => navigator.clipboard?.writeText(link.signing_link)}>Copy</button></>}</div>}
      {deliveries.length > 0 && <><h4>Email delivery</h4>
        <table className="table compact"><tbody>{deliveries.map((m: any) => <tr key={m.id}><td>{when(m.created_at)}</td>
          <td><Badge tone={m.delivery_status === 'delivered' ? 'ok' : m.delivery_status === 'failed' ? 'bad' : 'warn'}>{m.delivery_status}</Badge></td>
          <td><small>{deliveryText(m)}{m.delivered_at && <> · {when(m.delivered_at)}</>}{m.provider_message_id && <><br />Message ID <code>{m.provider_message_id}</code></>}</small></td></tr>)}</tbody></table>
        {deliveries.some((m: any) => m.delivery_status === 'queued_external') && <button className="btn sm" onClick={() => d.reload()}>Refresh delivery status</button>}</>}
      {company && company.user_id === me?.user.id && !company.signed_at && packet.status !== 'voided' && <Panel title="Agent signature — on behalf of Student Loans Solutions">
        <p className="small">{definition.signature_points.filter((x: any) => x.role === 'company').map((x: any) => x.title).join(', ')}{!clientSigned && ' — you may sign before or after the client.'}</p>
        <div className="row"><input value={sigName} onChange={(e) => setSigName(e.target.value)} aria-label="Your full name" /><button className="btn btn-gold" onClick={() => act(() => api(`/agreements/packets/${id}/countersign`, { body: { intent: true, signature_name: sigName, points: definition.signature_points.filter((x: any) => x.role === 'company').map((x: any) => x.id) } }))}>I sign as {company.name}</button></div>
      </Panel>}
      {company && !company.signed_at && company.user_id !== me?.user.id && packet.status !== 'voided' && <p className="note small">Waiting for the agent signature of <b>{company.name}</b> (the agent the client is assigned to).</p>}
      <h4>Signers</h4>
      <table className="table compact"><tbody>{signers.map((s: any) => <tr key={s.id}><td><b>{s.role}</b> {s.name}<br /><small className="muted">{s.email}</small></td><td><Badge tone={s.status === 'signed' ? 'ok' : 'warn'}>{s.status}</Badge></td>
        <td><small>viewed {when(s.viewed_at)}<br />consent {when(s.consented_at)}<br />signed {when(s.signed_at)}</small></td></tr>)}</tbody></table>
      <h4>Signature points ({marks.length} signed)</h4>
      <ul className="points">{definition.signature_points.map((pt: any) => { const m = marks.find((x: any) => x.point_id === pt.id); return <li key={pt.id}>{m ? '✔' : pt.required ? '○' : '–'} <b>{pt.title}</b> <small className="muted">p.{pt.signature_at.page} · {pt.role}{pt.required ? '' : ' · optional'}{m ? ` · ${when(m.signed_at)}` : ''}</small></li>; })}
        {definition.not_signed.map((n: any) => <li key={n.id}>⊘ <b>{n.title}</b> <small className="muted">p.{n.page} · {n.reason}</small></li>)}</ul>
      <h4>Event chain</h4>
      <table className="table compact"><tbody>{events.map((e: any) => <tr key={e.seq}><td>{when(e.created_at)}</td><td><Badge tone="cyan">{e.event_type}</Badge></td><td><small>{e.actor}</small></td><td><code>{e.hash.slice(0, 12)}…</code></td></tr>)}</tbody></table>
    </div>
  );
}
