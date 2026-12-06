import { useEffect, useMemo, useState } from 'react';
import { api, download, when, ApiError } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, PageHeader, Panel, statusTone, useLoad } from '../components/ui';
import { useSearchParams } from 'react-router-dom';
import { agreementTone, deliveryText } from '../agreementStatus';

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
  return (
    <div>
      <PageHeader glyph="agreement" title="Agreement Center" subtitle="Native e-signature: approved templates, frozen packets, one-time links, per-signature consent and a hash-chained audit trail" />
      <ErrorNote error={err} />
      <Panel title="Templates">
        {(templates.data ?? []).some((t: any) => t.status === 'retired') && <p className="muted small">Retired versions are hidden: they cannot be used for new agreements, and agreements already created from them keep their original document.</p>}
        {templates.data?.length === 0 ? <Empty>No templates.</Empty> : <table className="table"><thead><tr><th>Template</th><th>Workspace</th><th>Status</th><th>Signature points</th><th>Fields</th><th>Source SHA-256</th><th>Packets</th><th /></tr></thead>
          <tbody>{templates.data?.filter((t: any) => t.status !== 'retired').map((t: any) => <tr key={t.id}><td><b>{t.name}</b><br /><small className="muted">{t.key} · v{t.version}</small></td><td>{t.business_name}</td><td><Badge tone={statusTone(t.status === 'approved' ? 'approved' : 'draft')}>{t.status}</Badge></td>
            <td>{t.signature_points}</td><td>{t.merge_fields}</td><td><code>{t.source_sha256.slice(0, 16)}…</code></td><td>{t.packets}</td>
            <td className="row"><button className="btn sm" onClick={() => showPdf(`/agreements/templates/${t.id}/source.pdf`)}>View PDF</button>
              {can('agreements.send') && t.status === 'approved' && <button className="btn sm btn-gold" onClick={() => setCreating(t.id)}>Prepare agreement</button>}</td></tr>)}</tbody></table>}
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
      {company && company.user_id === me?.user.id && !company.signed_at && packet.status !== 'voided' && <Panel title="Company countersignature">
        <p className="small">{definition.signature_points.filter((x: any) => x.role === 'company').map((x: any) => x.title).join(', ')}{!clientSigned && ' — you may sign before or after the client.'}</p>
        <div className="row"><input value={sigName} onChange={(e) => setSigName(e.target.value)} aria-label="Your full name" /><button className="btn btn-gold" onClick={() => act(() => api(`/agreements/packets/${id}/countersign`, { body: { intent: true, signature_name: sigName, points: definition.signature_points.filter((x: any) => x.role === 'company').map((x: any) => x.id) } }))}>I sign as {company.name}</button></div>
      </Panel>}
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
