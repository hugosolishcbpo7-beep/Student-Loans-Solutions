/**
 * Agreement template builder (Agreement Center): place CRM fields, signatures, signing dates and draft-schedule rows on
 * the pages of an uploaded PDF — click a field in the list, then click on the page; drag to adjust. Every field is a CRM
 * value (client record, Agreement Info, payment card, custom fields), so agreements built from the template fill
 * themselves from the client file. Drafts are editable; an approved template is frozen (start a new version to change it).
 * The PDF pages are drawn with pdf.js (Mozilla, Apache-2.0) in the browser; nothing leaves the installation.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, ApiError, tenantHeaders } from '../api';
import { useApp } from '../state';
import { Badge, ErrorNote, Field, useLoad } from '../components/ui';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type Pl = { page: number; x: number; y: number };
/** A field placement may set its own maximum width (points) and 1 or 2 lines (wraps, e.g. an address, at a comma). */
type FieldPl = Pl & { w?: number; lines?: 1 | 2 };
type MergeField = { key: string; label: string; required: boolean; placements: FieldPl[]; type?: string; sensitive?: boolean };
type Sig = { id: string; role: 'client' | 'company'; kind?: 'signature' | 'initials'; required: boolean; title: string; note?: string | null; signature_at: Pl; date_at: Pl | null };
type Draft = { n: number; date_at: Pl; amount_at: Pl };
/** "Edit printed text": covers the PDF's own wording (w points wide) and prints new text there, black Times like the original. */
type TextEdit = { id: string; page: number; x: number; y: number; w: number; size: number; style: 'bold-italic' | 'bold' | 'italic' | 'regular'; text: string };
type Def = { pages: number; merge_fields: MergeField[]; signature_points: Sig[]; draft_schedule: Draft[]; not_signed: any[]; excluded_fields: any[]; text_edits: TextEdit[] };
type CatalogItem = { key: string; label: string; type: string; sensitive: boolean; group: string; custom?: boolean; section?: string };
type Tool = { kind: 'field'; key: string } | { kind: 'sig'; role: 'client' | 'company'; initials?: boolean } | { kind: 'date'; id: string } | { kind: 'draft'; n: number; part: 'date_at' | 'amount_at' } | { kind: 'text' } | null;
type Sel = { kind: 'field'; key: string; i: number } | { kind: 'sig'; id: string; part: 'signature_at' | 'date_at' } | { kind: 'draft'; n: number; part: 'date_at' | 'amount_at' } | { kind: 'text'; id: string } | null;

async function fetchBytes(path: string, init?: RequestInit) {
  const r = await fetch(`/api${path}`, { ...init, headers: { ...tenantHeaders(), ...(init?.body ? { 'content-type': 'application/json' } : {}) } });
  if (!r.ok) { let m = `HTTP ${r.status}`; try { m = (await r.json()).error?.message ?? m; } catch { /* binary */ } throw new ApiError(r.status, 'pdf', m); }
  return r.arrayBuffer();
}
const round = (n: number) => Math.round(n * 10) / 10;
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

export default function TemplateBuilder({ templateId, onClose }: { templateId: string; onClose: (changed: boolean) => void }) {
  const { can } = useApp();
  const t = useLoad(() => api(`/agreements/templates/${templateId}`), [templateId]);
  const catalog = useLoad<CatalogItem[]>(() => api('/agreements/field-catalog'));
  const leads = useLoad(() => api('/crm/leads?limit=200'));
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [def, setDef] = useState<Def | null>(null);
  const [meta, setMeta] = useState<{ name: string; language: string; doc_type: string; disclosures: string } | null>(null);
  const [page, setPage] = useState(1); const [zoom, setZoom] = useState(1);
  const [tool, setTool] = useState<Tool>(null); const [sel, setSel] = useState<Sel>(null);
  const [q, setQ] = useState(''); const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState(''); const [dirty, setDirty] = useState(false); const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<string | null>(null); const [previewLead, setPreviewLead] = useState('');
  const editable = t.data?.status === 'draft' && can('agreements.template');
  const canFields = can('agreements.template') && can('designer.write') && can('designer.publish');
  const [cfOpen, setCfOpen] = useState(false); const [cfEdit, setCfEdit] = useState<CatalogItem | null>(null);

  useEffect(() => {
    if (!t.data || dirty) return;   // live updates never overwrite unsaved placements
    const d = t.data.definition as Def;
    setDef({ pages: d.pages, merge_fields: d.merge_fields ?? [], signature_points: d.signature_points ?? [], draft_schedule: d.draft_schedule ?? [], not_signed: d.not_signed ?? [], excluded_fields: d.excluded_fields ?? [], text_edits: d.text_edits ?? [] });
    setMeta({ name: t.data.name, language: t.data.language ?? 'en', doc_type: t.data.doc_type ?? 'service_agreement', disclosures: (t.data.disclosures ?? []).join('\n') });
  }, [t.data, dirty]);
  // Unsaved placements: the browser asks before the page is closed or reloaded.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);
  // The template's PDF never changes, so it is loaded once: saves and live updates never re-draw the pages.
  useEffect(() => {
    let live = true;
    fetchBytes(`/agreements/templates/${templateId}/source.pdf`).then((buf) => pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise).then((d2) => { if (live) setDoc(d2); }).catch(setErr);
    return () => { live = false; };
  }, [templateId]);

  const change = (fn: (d: Def) => Def) => { setDef((d) => (d ? fn(structuredClone(d)) : d)); setDirty(true); setMsg(''); };
  const cat = useMemo(() => new Map((catalog.data ?? []).map((c) => [c.key, c])), [catalog.data]);

  // ── placing ──
  const place = (p: Pl) => {
    if (!tool || !editable) return;
    if (tool.kind === 'field') change((d) => {
      const f = d.merge_fields.find((x) => x.key === tool.key);
      if (f) { f.placements.push(p); setSel({ kind: 'field', key: tool.key, i: f.placements.length - 1 }); }
      else { const c = cat.get(tool.key)!; d.merge_fields.push({ key: c.key, label: c.label, required: false, placements: [p] }); setSel({ kind: 'field', key: c.key, i: 0 }); }
      return d;
    });
    if (tool.kind === 'sig') change((d) => {
      const pre = tool.initials ? `${tool.role}_ini` : `${tool.role}_sig`;
      let n = d.signature_points.length + 1; while (d.signature_points.some((s) => s.id === `${pre}_${n}`)) n++;
      const id = `${pre}_${n}`;
      d.signature_points.push({ id, role: tool.role, kind: tool.initials ? 'initials' : 'signature', required: true, title: `${tool.role === 'client' ? 'Client' : 'Agent (on behalf of the company)'} ${tool.initials ? 'initials' : 'signature'} — page ${p.page}`, note: null, signature_at: p, date_at: null });
      setSel({ kind: 'sig', id, part: 'signature_at' }); setTool(tool.initials ? null : { kind: 'date', id });   // signatures: next click is the date next to it
      return d;
    });
    if (tool.kind === 'date') { change((d) => { const s = d.signature_points.find((x) => x.id === tool.id); if (s) s.date_at = p; return d; }); setSel({ kind: 'sig', id: tool.id, part: 'date_at' }); setTool(null); return; }
    if (tool.kind === 'draft') change((d) => {
      let r = d.draft_schedule.find((x) => x.n === tool.n);
      if (!r) { r = { n: tool.n, date_at: p, amount_at: { ...p, x: Math.min(p.x + 200, 560) } }; d.draft_schedule.push(r); d.draft_schedule.sort((a, b) => a.n - b.n); }
      else r[tool.part] = p;
      setSel({ kind: 'draft', n: tool.n, part: tool.part });
      setTool(tool.part === 'date_at' ? { kind: 'draft', n: tool.n, part: 'amount_at' } : tool.n < 24 ? { kind: 'draft', n: tool.n + 1, part: 'date_at' } : null);
      return d;
    });
    if (tool.kind === 'text') {
      change((d) => { let n = d.text_edits.length + 1; while (d.text_edits.some((e) => e.id === `text_${n}`)) n++;
        d.text_edits.push({ id: `text_${n}`, page: p.page, x: p.x, y: p.y, w: 100, size: 11, style: 'bold-italic', text: 'New text' }); setSel({ kind: 'text', id: `text_${n}` }); return d; });
      setTool(null); return;
    }
    if (tool.kind === 'field') setTool(null);
  };
  const moveSel = (s: NonNullable<Sel>, p: Pl) => change((d) => {
    if (s.kind === 'field') { const f = d.merge_fields.find((x) => x.key === s.key); if (f) f.placements[s.i] = { ...f.placements[s.i], ...p }; }   // keeps width / lines
    if (s.kind === 'sig') { const x = d.signature_points.find((y) => y.id === s.id); if (x) x[s.part] = p; }
    if (s.kind === 'draft') { const r = d.draft_schedule.find((y) => y.n === s.n); if (r) r[s.part] = p; }
    if (s.kind === 'text') { const e = d.text_edits.find((y) => y.id === s.id); if (e) { e.x = p.x; e.y = p.y; e.page = p.page; } }
    return d;
  });
  const removeSel = () => { if (!sel) return; change((d) => {
    if (sel.kind === 'field') { const f = d.merge_fields.find((x) => x.key === sel.key)!; f.placements.splice(sel.i, 1); if (!f.placements.length) d.merge_fields = d.merge_fields.filter((x) => x.key !== sel.key); }
    if (sel.kind === 'sig') { if (sel.part === 'date_at') d.signature_points.find((x) => x.id === sel.id)!.date_at = null; else d.signature_points = d.signature_points.filter((x) => x.id !== sel.id); }
    if (sel.kind === 'draft') d.draft_schedule = d.draft_schedule.filter((x) => x.n !== sel.n);
    if (sel.kind === 'text') d.text_edits = d.text_edits.filter((x) => x.id !== sel.id);
    return d;
  }); setSel(null); };

  // ── saving / preview / approve ──
  const body = () => ({ name: meta!.name, language: meta!.language, doc_type: meta!.doc_type,
    disclosures: meta!.disclosures.split('\n').map((x) => x.trim()).filter(Boolean),
    definition: { merge_fields: def!.merge_fields.map(({ key, label, required, placements }) => ({ key, label, required, placements })), signature_points: def!.signature_points,
      draft_schedule: def!.draft_schedule, not_signed: def!.not_signed, excluded_fields: def!.excluded_fields, text_edits: def!.text_edits } });
  const save = async () => { setErr(null); try { const out = await api(`/agreements/templates/${templateId}`, { method: 'PUT', body: body() }); t.setData(out); setDirty(false); setSaved(true); setMsg('Saved'); } catch (e) { setErr(e); throw e; } };
  const showPreview = async (withLead: boolean) => {
    setErr(null);
    try {
      const buf = await fetchBytes(`/agreements/templates/${templateId}/preview.pdf`, { method: 'POST', body: JSON.stringify({ ...(withLead && previewLead ? { lead_id: previewLead } : {}), ...(editable ? { definition: body().definition } : {}) }) });
      setPreview(URL.createObjectURL(new Blob([buf], { type: 'application/pdf' })));
    } catch (e) { setErr(e); }
  };
  const approve = async () => {
    if (!window.confirm('Approve this template? It becomes the version used for new agreements, older approved versions of it are retired, and it can no longer be edited.')) return;
    try { if (dirty) await save(); await api(`/agreements/templates/${templateId}/approve`, { body: {} }); onClose(true); } catch (e) { setErr(e); }
  };

  const deleteCustom = async (c: CatalogItem) => {
    if (!window.confirm(`Delete the field “${c.label}” from the client profile${placedCount(c.key) ? ' and remove its tags from this template' : ''}? Values already saved for clients are kept in their history.`)) return;
    setErr(null);
    try {
      await api(`/agreements/field-catalog/custom/${c.key}`, { method: 'DELETE' });
      if (placedCount(c.key) && editable) { change((d) => { d.merge_fields = d.merge_fields.filter((f) => f.key !== c.key); return d; }); if (sel?.kind === 'field' && sel.key === c.key) setSel(null); }
      if (tool?.kind === 'field' && tool.key === c.key) setTool(null);
      catalog.reload(); setMsg(`Field “${c.label}” deleted${placedCount(c.key) && editable ? ' — Save to keep the template change' : ''}`);
    } catch (e) { setErr(e); }
  };

  if (!t.data || !def || !meta) return <div className="tb"><p className="muted">Loading template…</p><ErrorNote error={err ?? t.error} /></div>;
  const placedCount = (k: string) => def.merge_fields.find((f) => f.key === k)?.placements.length ?? 0;
  const groups = [...new Set((catalog.data ?? []).map((c) => c.group))];
  const nextDraft = (() => { for (let n = 1; n <= 24; n++) if (!def.draft_schedule.some((r) => r.n === n)) return n; return null; })();
  const clientSigs = def.signature_points.filter((s) => s.role === 'client');
  const selField = sel?.kind === 'field' ? def.merge_fields.find((f) => f.key === sel.key) : null;
  const selSig = sel?.kind === 'sig' ? def.signature_points.find((s) => s.id === sel.id) : null;
  const selText = sel?.kind === 'text' ? def.text_edits.find((e) => e.id === sel.id) : null;
  const setText = (patch: Partial<TextEdit>) => selText && change((d) => { Object.assign(d.text_edits.find((e) => e.id === selText.id)!, patch); return d; });
  const toolText = !tool ? null : tool.kind === 'field' ? `Click on the page where “${cat.get(tool.key)?.label ?? tool.key}” goes` : tool.kind === 'sig' ? `Click where the ${tool.role} ${tool.initials ? 'initials go' : 'signature goes'}`
    : tool.kind === 'date' ? 'Now click where the signing date goes (or Esc to skip)' : tool.kind === 'text' ? 'Click at the start of the printed words to replace (on their baseline)' : `Click where the ${ordinal(tool.n)} draft ${tool.part === 'date_at' ? 'date' : 'amount'} goes`;

  return <div className="tb" onKeyDown={(e) => { if (e.key === 'Escape') setTool(null); if ((e.key === 'Delete' || e.key === 'Backspace') && sel && editable && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) removeSel(); }} tabIndex={-1}>
    <div className="tb-top row wrap">
      <b className="tb-title">Template builder</b>
      <Badge tone={t.data.status === 'approved' ? 'ok' : t.data.status === 'draft' ? 'warn' : 'muted'}>{t.data.status}</Badge>
      <small className="muted">{t.data.key} · v{t.data.version} · {def.pages} pages</small>
      <span className="spacer" />
      {editable && <button className="btn sm btn-gold" disabled={!dirty} onClick={() => save().catch(() => undefined)}>Save</button>}
      <button className="btn sm" onClick={() => showPreview(false)}>Preview with field names</button>
      <select aria-label="Client for preview" value={previewLead} onChange={(e) => setPreviewLead(e.target.value)}><option value="">Preview with a client…</option>{leads.data?.map((l: any) => <option key={l.id} value={l.id}>{l.first_name} {l.last_name}</option>)}</select>
      <button className="btn sm" disabled={!previewLead} onClick={() => showPreview(true)}>Preview</button>
      {editable && can('agreements.template') && <button className="btn sm btn-gold" disabled={!clientSigs.some((s) => s.required)} title={clientSigs.length ? '' : 'Place at least one client signature first'} onClick={approve}>Approve</button>}
      <button className="btn sm btn-ghost" onClick={() => { if (!dirty || window.confirm('Close without saving your changes?')) onClose(saved); }}>Close</button>
    </div>
    <ErrorNote error={err} />{msg && <small className="ok-text" role="status">{msg}</small>}
    {!editable && <p className="note small">{t.data.status === 'draft' ? 'Your role can view this template but not change it.' : 'This template is approved and frozen, so every agreement created from it matches it exactly. Use “New version” in the Agreement Center to change it.'}</p>}
    <div className="tb-body">
      <aside className="tb-palette" aria-label="Fields">
        <div className="form-grid one">
          <Field label="Template name"><input aria-label="Template name" disabled={!editable} value={meta.name} onChange={(e) => { setMeta({ ...meta, name: e.target.value }); setDirty(true); }} /></Field>
          <div className="row"><Field label="Language"><select aria-label="Language" disabled={!editable} value={meta.language} onChange={(e) => { setMeta({ ...meta, language: e.target.value }); setDirty(true); }}><option value="en">English</option><option value="es">Español</option></select></Field>
            <Field label="Type"><select aria-label="Document type" disabled={!editable} value={meta.doc_type} onChange={(e) => { setMeta({ ...meta, doc_type: e.target.value }); setDirty(true); }}><option value="service_agreement">Service agreement</option><option value="other">Other document</option></select></Field></div>
        </div>
        <h4>Signatures</h4>
        <div className="tb-tools">
          <button className={`btn sm ${tool?.kind === 'sig' && tool.role === 'client' && !tool.initials ? 'btn-gold' : ''}`} disabled={!editable} onClick={() => setTool({ kind: 'sig', role: 'client' })}>✍ Client signature + date</button>
          <button className={`btn sm ${tool?.kind === 'sig' && tool.role === 'client' && tool.initials ? 'btn-gold' : ''}`} disabled={!editable} onClick={() => setTool({ kind: 'sig', role: 'client', initials: true })}>✎ Client initials</button>
          <button className={`btn sm ${tool?.kind === 'sig' && tool.role === 'company' ? 'btn-gold' : ''}`} disabled={!editable} onClick={() => setTool({ kind: 'sig', role: 'company' })}>✍ Agent signature (the person who sends it)</button>
          {nextDraft && <button className={`btn sm ${tool?.kind === 'draft' ? 'btn-gold' : ''}`} disabled={!editable} onClick={() => setTool({ kind: 'draft', n: nextDraft, part: 'date_at' })}>$ Draft schedule rows (from #{nextDraft})</button>}
        </div>
        <small className="muted">{def.signature_points.length} signature(s) · {def.draft_schedule.length} draft row(s)</small>
        <h4>Printed text</h4>
        <div className="tb-tools"><button className={`btn sm ${tool?.kind === 'text' ? 'btn-gold' : ''}`} disabled={!editable} onClick={() => setTool({ kind: 'text' })}>✎ Edit printed text</button></div>
        <small className="muted">Change the document's own wording without a new PDF (e.g. “Permanent Address:” → “Address:”): click where the words start, type the new text, set how wide to cover. {def.text_edits.length} edit(s).</small>
        <h4>CRM fields</h4>
        <input type="search" aria-label="Search fields" placeholder="Search fields…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="tb-fields">{groups.map((g) => { const items = (catalog.data ?? []).filter((c) => c.group === g && (!q || c.label.toLowerCase().includes(q.toLowerCase()))); if (!items.length) return null;
          return <div key={g}><small className="tb-group">{g}</small>{items.map((c) => <div key={c.key} className="tb-field-row"><button className={`tb-field ${tool?.kind === 'field' && tool.key === c.key ? 'on' : ''} ${placedCount(c.key) ? 'placed' : ''}`} disabled={!editable}
            onClick={() => setTool({ kind: 'field', key: c.key })} title={c.sensitive ? 'Sensitive: masked on the review copy, full on the signed agreement' : undefined}>
            <span>{c.label}</span>{c.sensitive && <Badge tone="warn">sensitive</Badge>}{placedCount(c.key) > 0 && <Badge tone="ok">{placedCount(c.key)}</Badge>}
</button>
            {c.custom && canFields && <span className="tb-cf-actions">
              <button className="btn-link" aria-label={`Rename or move ${c.label}`} title="Rename or move to another section" onClick={() => setCfEdit(c)}>✎</button>
              <button className="btn-link" aria-label={`Delete ${c.label}`} title="Delete this field from the client profile" onClick={() => deleteCustom(c)}>×</button></span>}</div>)}</div>; })}</div>
        {canFields && <button className="btn sm" onClick={() => setCfOpen(true)}>+ New custom field</button>}
        <small className="muted">Name any field you need: it is added to the client profile (client file or Agreement Info) so agents collect it, and you place it here. ✎ renames or moves it, × deletes it. All fields can also be managed in System Designer → Modules &amp; Fields.</small>
      </aside>

      <main className="tb-canvas">
        <div className="row wrap tb-pager">
          <button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page">‹</button>
          <span>Page <input aria-label="Page" type="number" min={1} max={def.pages} value={page} onChange={(e) => setPage(Math.min(def.pages, Math.max(1, Number(e.target.value) || 1)))} /> of {def.pages}</span>
          <button className="btn sm" disabled={page >= def.pages} onClick={() => setPage(page + 1)} aria-label="Next page">›</button>
          <select aria-label="Zoom" value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>{[0.75, 1, 1.25, 1.5, 2].map((z) => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}</select>
          {toolText && <span className="tb-hint" role="status">{toolText} <button className="btn-link" onClick={() => setTool(null)}>cancel</button></span>}
        </div>
        {doc ? <PageCanvas doc={doc} page={page} zoom={zoom} def={def} cat={cat} sel={sel} placing={!!tool && editable} editable={editable} onPlace={place} onSelect={setSel} onMove={moveSel} /> : <p className="muted">Loading the PDF…</p>}
        <div className="tb-pagestrip">{Array.from({ length: def.pages }, (_, i) => i + 1).map((n) => {
          const k = def.merge_fields.reduce((s, f) => s + f.placements.filter((p) => p.page === n).length, 0) + def.signature_points.filter((s) => s.signature_at.page === n).length + def.draft_schedule.filter((r) => r.date_at.page === n).length;
          return <button key={n} className={`btn sm ${n === page ? 'btn-gold' : 'btn-ghost'}`} onClick={() => setPage(n)} aria-label={`Page ${n}${k ? `, ${k} items` : ''}`}>{n}{k ? <sup>{k}</sup> : null}</button>; })}</div>
      </main>

      <aside className="tb-props" aria-label="Selected item">
        <h4>Selected</h4>
        {!sel && <p className="muted small">Click an item on the page to edit or move it. Drag to adjust (arrow keys nudge, Shift = 10); Delete removes it.</p>}
        {selField && sel?.kind === 'field' && <div className="stack">
          <Field label="Label"><input aria-label="Field label" disabled={!editable} value={selField.label} onChange={(e) => change((d) => { d.merge_fields.find((f) => f.key === selField.key)!.label = e.target.value; return d; })} /></Field>
          <small className="muted">CRM value: {cat.get(selField.key)?.label ?? selField.key}{cat.get(selField.key)?.sensitive ? ' · sensitive' : ''}</small>
          <label className="check"><input type="checkbox" disabled={!editable} checked={selField.required} onChange={(e) => change((d) => { d.merge_fields.find((f) => f.key === selField.key)!.required = e.target.checked; return d; })} /> Required before sending</label>
          {(() => { const pl = selField.placements[sel.i]; if (!pl) return null;
            const setPl = (patch: Partial<FieldPl>) => change((d) => { const f = d.merge_fields.find((x) => x.key === selField.key)!; const cur = { ...f.placements[sel.i], ...patch }; if (!cur.w) delete cur.w; if (cur.lines !== 2) delete cur.lines; f.placements[sel.i] = cur; return d; });
            return <div className="row wrap">
              <Field label="Lines"><select aria-label="Lines" disabled={!editable} value={pl.lines ?? 1} onChange={(e) => setPl({ lines: Number(e.target.value) as 1 | 2 })}><option value={1}>1 line</option><option value={2}>2 lines (wraps, e.g. at a comma)</option></select></Field>
              <Field label="Max width (pt)" hint="Stops before the next label; blank = automatic"><input aria-label="Max width" type="number" min={20} max={560} disabled={!editable} value={pl.w ?? ''} placeholder="auto" onChange={(e) => setPl({ w: e.target.value ? Math.max(20, Math.min(560, Number(e.target.value))) : undefined })} /></Field>
            </div>; })()}
          <small>Placed on: {selField.placements.map((p, i) => <button key={i} className={`btn-link ${i === sel.i ? 'on' : ''}`} onClick={() => { setPage(p.page); setSel({ kind: 'field', key: selField.key, i }); }}>p.{p.page}</button>)}</small>
          {editable && <button className="btn sm" onClick={() => setTool({ kind: 'field', key: selField.key })}>+ Place again (another page)</button>}
        </div>}
        {selSig && <div className="stack">
          <Field label="Title"><input aria-label="Signature title" disabled={!editable} value={selSig.title} onChange={(e) => change((d) => { d.signature_points.find((s) => s.id === selSig.id)!.title = e.target.value; return d; })} /></Field>
          <Field label="Signer"><select aria-label="Signer" disabled={!editable} value={selSig.role} onChange={(e) => change((d) => { d.signature_points.find((s) => s.id === selSig.id)!.role = e.target.value as Sig['role']; return d; })}><option value="client">Client</option><option value="company">The person who sends it (on behalf of the company)</option></select></Field>
          <label className="check"><input type="checkbox" disabled={!editable} checked={selSig.required} onChange={(e) => change((d) => { d.signature_points.find((s) => s.id === selSig.id)!.required = e.target.checked; return d; })} /> Required</label>
          <small>Date: {selSig.date_at ? `page ${selSig.date_at.page}` : 'none'}</small>
          {editable && <button className="btn sm" onClick={() => setTool({ kind: 'date', id: selSig.id })}>{selSig.date_at ? 'Move the date' : '+ Place the date'}</button>}
        </div>}
        {selText && <div className="stack">
          <Field label="New text"><input aria-label="New text" disabled={!editable} value={selText.text} maxLength={200} onChange={(e) => setText({ text: e.target.value })} /></Field>
          <div className="row wrap">
            <Field label="Style"><select aria-label="Text style" disabled={!editable} value={selText.style} onChange={(e) => setText({ style: e.target.value as TextEdit['style'] })}><option value="bold-italic">Bold italic</option><option value="bold">Bold</option><option value="italic">Italic</option><option value="regular">Regular</option></select></Field>
            <Field label="Size (pt)"><input aria-label="Text size" type="number" min={5} max={40} step={0.5} disabled={!editable} value={selText.size} onChange={(e) => setText({ size: Math.max(5, Math.min(40, Number(e.target.value) || 11)) })} /></Field>
            <Field label="Cover width (pt)" hint="How much of the original wording is hidden"><input aria-label="Cover width" type="number" min={2} max={600} disabled={!editable} value={selText.w} onChange={(e) => setText({ w: Math.max(2, Math.min(600, Number(e.target.value) || 100)) })} /></Field>
          </div>
          <small className="muted">Use “Preview with field names” to check it. Leave the text empty to just hide the original words.</small>
        </div>}
        {sel?.kind === 'draft' && <p className="small">{ordinal(sel.n)} draft {sel.part === 'date_at' ? 'date' : 'amount'} — filled from the client's draft schedule (Agreement Info).</p>}
        {sel && editable && <button className="btn sm btn-ghost" onClick={removeSel}>Remove</button>}
        <h4>Disclosures</h4>
        <small className="muted">Shown to the client before signing, one per line{meta.language === 'es' ? ' — write them in Spanish for a Spanish agreement' : ''}.</small>
        <textarea aria-label="Disclosures" rows={8} disabled={!editable} value={meta.disclosures} onChange={(e) => { setMeta({ ...meta, disclosures: e.target.value }); setDirty(true); }} />
        <h4>Checklist</h4>
        <ul className="small tb-check">
          <li className={clientSigs.some((s) => s.required) ? 'ok-text' : 'bad-text'}>{clientSigs.length} client signature(s)</li>
          <li>{def.merge_fields.length} CRM field(s), {def.merge_fields.reduce((s, f) => s + f.placements.length, 0)} position(s)</li>
          <li>{def.merge_fields.filter((f) => f.required).length} required before sending</li>
        </ul>
      </aside>
    </div>
    {cfOpen && <CustomFieldForm sections={sectionsOf(catalog.data ?? [])} onClose={() => setCfOpen(false)} onCreated={(c) => { setCfOpen(false); catalog.reload(); setMsg(`Field “${c.label}” added to the client profile (${c.group.replace('Custom — ', '')} → ${c.section})${editable ? ' — click on the page where it goes' : ''}`); if (editable) setTool({ kind: 'field', key: c.key }); }} />}
    {cfEdit && <CustomFieldForm field={cfEdit} sections={sectionsOf(catalog.data ?? [])} onClose={() => setCfEdit(null)} onCreated={(c) => { setCfEdit(null); catalog.reload(); if (editable && def.merge_fields.some((f) => f.key === c.key)) change((d) => { const f = d.merge_fields.find((x) => x.key === c.key); if (f && f.label === cfEdit.label) f.label = c.label; return d; }); setMsg(`Field “${c.label}” updated`); }} />}
    {preview && <div className="pdf-modal" role="dialog" aria-modal="true" aria-label="Template preview"><div className="row between"><b>Preview</b><button className="btn" onClick={() => { URL.revokeObjectURL(preview); setPreview(null); }}>Close</button></div><iframe title="Template preview" src={preview} /></div>}
  </div>;
}

const sectionsOf = (cat: CatalogItem[]) => ({
  leads: [...new Set(cat.filter((c) => c.custom && c.key.startsWith('cf_leads_')).map((c) => c.section!))],
  service_info: [...new Set(cat.filter((c) => c.custom && c.key.startsWith('cf_service_info_')).map((c) => c.section!))],
});
const CF_TYPES: [string, string][] = [['text', 'Text'], ['long_text', 'Long text'], ['number', 'Number'], ['currency', 'Money ($)'], ['percentage', 'Percentage'], ['date', 'Date'], ['boolean', 'Yes / No'], ['dropdown', 'Dropdown'], ['email', 'Email'], ['phone', 'Phone']];

/** Name a new custom field (or rename / move an existing one). New fields go to the client profile so they are collected. */
function CustomFieldForm({ field, sections, onClose, onCreated }: { field?: CatalogItem; sections: { leads: string[]; service_info: string[] }; onClose: () => void; onCreated: (c: CatalogItem) => void }) {
  const editMod = field ? (field.key.startsWith('cf_leads_') ? 'leads' : 'service_info') : null;
  const [label, setLabel] = useState(field?.label ?? ''); const [module, setModule] = useState<'leads' | 'service_info'>(editMod ?? 'service_info');
  const [type, setType] = useState('text'); const [options, setOptions] = useState(''); const [help, setHelp] = useState('');
  const [section, setSection] = useState(field?.section ?? ''); const [newSection, setNewSection] = useState('');
  const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const list = sections[module]; const sec = section === '__new' ? newSection.trim() : section || (list[0] ?? 'Agreement fields');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      if (field) { await api(`/agreements/field-catalog/custom/${field.key}`, { method: 'PATCH', body: { label: label.trim(), section: sec } }); onCreated({ ...field, label: label.trim(), section: sec }); }
      else onCreated(await api<CatalogItem>('/agreements/field-catalog/custom', { body: { label: label.trim(), module, type, section: sec, ...(type === 'dropdown' ? { options: options.split(',').map((x) => x.trim()).filter(Boolean) } : {}), ...(help.trim() ? { help: help.trim() } : {}) } }));
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return <div className="pdf-modal tb-cf-modal" role="dialog" aria-modal="true" aria-label={field ? 'Edit custom field' : 'New custom field'}>
    <form className="form-grid one" onSubmit={submit}>
      <b>{field ? 'Rename or move field' : 'New custom field'}</b>
      <Field label="Field name"><input aria-label="Field name" autoFocus required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Nombre del cónyuge, Vehicle VIN, Campaign code" /></Field>
      <Field label="Collected on"><select aria-label="Collected on" disabled={!!field} value={module} onChange={(e) => { setModule(e.target.value as 'leads' | 'service_info'); setSection(''); }}><option value="service_info">Client file → Agreement Info</option><option value="leads">Client file → contact / Additional Information</option></select></Field>
      {!field && <Field label="Type"><select aria-label="Field type" value={type} onChange={(e) => setType(e.target.value)}>{CF_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>}
      {type === 'dropdown' && !field && <Field label="Choices (comma separated)"><input aria-label="Choices" required value={options} onChange={(e) => setOptions(e.target.value)} placeholder="Option A, Option B" /></Field>}
      <Field label="Section"><select aria-label="Section" value={section || (list[0] ?? '__new')} onChange={(e) => setSection(e.target.value)}>{list.map((x) => <option key={x} value={x}>{x}</option>)}<option value="__new">+ New section…</option></select></Field>
      {(section === '__new' || (!section && !list.length)) && <Field label="New section name"><input aria-label="New section name" value={newSection} onChange={(e) => { setNewSection(e.target.value); setSection('__new'); }} placeholder="Agreement fields" /></Field>}
      {!field && <Field label="Help text for agents (optional)"><input aria-label="Help text" maxLength={200} value={help} onChange={(e) => setHelp(e.target.value)} /></Field>}
      <ErrorNote error={err} />
      <div className="row"><button className="btn btn-gold" disabled={busy || !label.trim() || !sec}>{field ? 'Save' : 'Create field'}</button><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
    </form>
  </div>;
}

/** One PDF page with the placed items drawn over it. Coordinates are PDF points (origin bottom-left, text baseline). */
function PageCanvas({ doc, page, zoom, def, cat, sel, placing, editable, onPlace, onSelect, onMove }: {
  doc: pdfjs.PDFDocumentProxy; page: number; zoom: number; def: Def; cat: Map<string, CatalogItem>; sel: Sel; placing: boolean; editable: boolean;
  onPlace: (p: Pl) => void; onSelect: (s: Sel) => void; onMove: (s: NonNullable<Sel>, p: Pl) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [vp, setVp] = useState<pdfjs.PageViewport | null>(null);
  const [drag, setDrag] = useState<{ s: NonNullable<Sel>; dx: number; dy: number; x: number; y: number; ox: number; oy: number } | null>(null);
  useEffect(() => {
    let task: pdfjs.RenderTask | null = null; let live = true;
    doc.getPage(page).then((pg) => {
      if (!live || !canvas.current) return;
      const v = pg.getViewport({ scale: zoom }); const ratio = window.devicePixelRatio || 1;
      const c = canvas.current; c.width = Math.floor(v.width * ratio); c.height = Math.floor(v.height * ratio); c.style.width = `${v.width}px`; c.style.height = `${v.height}px`;
      const ctx = c.getContext('2d')!; ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      task = pg.render({ canvasContext: ctx, canvas: c, viewport: v }); task.promise.catch(() => undefined); setVp(v);
    });
    return () => { live = false; task?.cancel(); };
  }, [doc, page, zoom]);
  const toPdf = (px: number, py: number): Pl => { const [x, y] = vp!.convertToPdfPoint(px, py); return { page, x: round(Math.max(0, x)), y: round(Math.max(0, y)) }; };
  const toPx = (p: Pl) => vp!.convertToViewportPoint(p.x, p.y);
  type Item = { s: NonNullable<Sel>; p: Pl; text: string; cls: string; w?: number; lines?: number; edit?: TextEdit };
  const items: Item[] = [];
  for (const f of def.merge_fields) f.placements.forEach((p, i) => { if (p.page === page) items.push({ s: { kind: 'field', key: f.key, i }, p, text: `${f.label}${p.lines === 2 ? ' ⤶2' : ''}`, cls: cat.get(f.key)?.sensitive ? 'sensitive' : 'field', w: p.w, lines: p.lines }); });
  for (const s of def.signature_points) {
    if (s.signature_at.page === page) items.push({ s: { kind: 'sig', id: s.id, part: 'signature_at' }, p: s.signature_at, text: `✍ ${s.role === 'client' ? 'Client' : 'Agent'} signature${s.required ? '' : ' (optional)'}`, cls: `sig ${s.role}` });
    if (s.date_at?.page === page) items.push({ s: { kind: 'sig', id: s.id, part: 'date_at' }, p: s.date_at, text: 'Signing date', cls: `sig date ${s.role}` });
  }
  for (const e of def.text_edits ?? []) if (e.page === page) items.push({ s: { kind: 'text', id: e.id }, p: e, text: e.text || '(hidden)', cls: 'text-edit', w: e.w, edit: e });
  for (const r of def.draft_schedule) { if (r.date_at.page === page) items.push({ s: { kind: 'draft', n: r.n, part: 'date_at' }, p: r.date_at, text: `${ordinal(r.n)} draft date`, cls: 'draft' }); if (r.amount_at.page === page) items.push({ s: { kind: 'draft', n: r.n, part: 'amount_at' }, p: r.amount_at, text: `${ordinal(r.n)} amount`, cls: 'draft' }); }
  const same = (a: Sel, b: Sel) => JSON.stringify(a) === JSON.stringify(b);
  const H = 15 * Math.max(0.8, zoom / 1.25);
  return <div className={`tb-page ${placing ? 'placing' : ''}`} style={vp ? { width: vp.width, height: vp.height } : undefined}
    onPointerDown={(e) => { if (!placing || !vp || (e.target as HTMLElement).closest('.tb-item')) return; const r = e.currentTarget.getBoundingClientRect(); onPlace(toPdf(e.clientX - r.left, e.clientY - r.top)); }}
    onPointerMove={(e) => { if (!drag || !vp) return; const r = e.currentTarget.getBoundingClientRect(); setDrag({ ...drag, x: e.clientX - r.left - drag.dx, y: e.clientY - r.top - drag.dy }); }}
    onPointerUp={() => { if (drag && vp) { if (Math.hypot(drag.x - drag.ox, drag.y - drag.oy) > 1.5) onMove(drag.s, toPdf(drag.x, drag.y)); setDrag(null); } }}>
    <canvas ref={canvas} aria-label={`Page ${page}`} />
    {vp && items.map((it) => { const [x, y] = drag && same(drag.s, it.s) ? [drag.x, drag.y] : toPx(it.p);
      return <button key={JSON.stringify(it.s)} type="button" className={`tb-item ${it.cls} ${same(sel, it.s) ? 'sel' : ''}`} style={{ left: x, top: y - H * (it.lines === 2 ? 1.6 : 1), height: H * (it.lines === 2 ? 2.1 : 1), fontSize: H * 0.62, ...(it.w ? { width: it.w * zoom, maxWidth: 'none', whiteSpace: it.lines === 2 ? 'normal' : 'nowrap' } : {}),
          ...(it.edit ? { top: y - it.edit.size * zoom * 1.12, height: it.edit.size * zoom * 1.4, fontSize: it.edit.size * zoom, fontFamily: "'Times New Roman', Times, serif", fontWeight: it.edit.style.startsWith('bold') ? 700 : 400, fontStyle: it.edit.style.endsWith('italic') ? 'italic' : 'normal' } : {}) }}
        title={`${it.text} — page ${it.p.page}, x ${it.p.x}, y ${it.p.y}`}
        onPointerDown={(e) => { e.stopPropagation(); onSelect(it.s); if (!editable) return; const host = e.currentTarget.parentElement!; host.setPointerCapture?.(e.pointerId); const [px, py] = toPx(it.p); const r = host.getBoundingClientRect(); setDrag({ s: it.s, dx: e.clientX - r.left - px, dy: e.clientY - r.top - py, x: px, y: py, ox: px, oy: py }); }}
        onKeyDown={(e) => { if (!editable || !e.key.startsWith('Arrow')) return; e.preventDefault(); const st = e.shiftKey ? 10 : 1; const d = ({ ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, st], ArrowDown: [0, -st] } as Record<string, number[]>)[e.key]; if (d) onMove(it.s, { ...it.p, x: round(it.p.x + d[0]), y: round(it.p.y + d[1]) }); }}>
        {it.text}</button>; })}
  </div>;
}
