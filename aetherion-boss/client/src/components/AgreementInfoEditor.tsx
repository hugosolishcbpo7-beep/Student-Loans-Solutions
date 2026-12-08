/**
 * Agreement Info tab → ⚙ Customize (super admin only; owner request 2026-12-07: "make all of these fields in the tab fully
 * customizable … add tabs and name the tabs and delete the tabs as needed"). For everyone, versioned in System Designer:
 *  - the sections you add (e.g. the MCA application): add, rename, reorder, delete; choose the file types they show for;
 *    their fields: add, rename, change type / choices / help, reorder, delete (values already saved are kept);
 *  - the built-in sections: rename the heading, show only for some file types, hide; built-in fields: rename or hide.
 */
import { useState } from 'react';
import { api } from '../api';
import { ErrorNote, Field } from './ui';
import { publishGrid, type GridDoc } from './GridSettings';

export const FILE_TYPES: [string, string][] = [['general', 'General'], ['student_loan', 'Student Loan'], ['debt_settlement', 'Debt Settlement'], ['mca_financing', 'MCA Financing'],
  ['mca_debt_resolution', 'MCA Debt Resolution'], ['auto_refinance', 'Auto Refinance'], ['medical_bills', 'Medical Bills'], ['personal_loan', 'Personal Loan'], ['debt_validation', 'Debt Validation']];
const TYPES: [string, string][] = [['text', 'Text'], ['long_text', 'Long text'], ['number', 'Number'], ['currency', 'Money ($)'], ['percentage', 'Percent'], ['date', 'Date'],
  ['boolean', 'Yes / No'], ['dropdown', 'Dropdown'], ['email', 'Email'], ['phone', 'Phone'], ['url', 'Web address']];
/** The built-in sections of Agreement Info and their fields (key → default label). */
export const BUILTIN_SECTIONS: { id: string; title: string; fields: [string, string][] }[] = [
  { id: 's1', title: 'Section 1 · Client information', fields: [['alternate_phone', 'Alternate phone']] },
  { id: 's2', title: 'Section 2 · Estimated summary of current federal student loans', fields: [['new_program', 'New program'], ['estimated_term', 'Estimated term'],
    ['estimated_new_payment_minor', 'Estimated new loan payment ($)'], ['estimated_total_balance_minor', 'Estimated total federal loan balance ($)'], ['loan_status', 'Loan status'], ['number_of_loans', 'Number of loans']] },
  { id: 's3', title: 'Section 3 · Required paperwork information', fields: [['id_number', "Driver's license / ID number"], ['id_state', 'ID state'], ['fsa_username', 'FSA username'], ['fsa_password', 'FSA password'],
    ['employer_name', 'Employer name'], ['employer_address', 'Employer street address'], ['employer_phone', 'Employer phone'], ['income_documentation', 'Form of documented income'], ['pslf_candidate', 'PSLF candidate']] },
  { id: 'household', title: 'Household & taxes (Student Loan Calculator)', fields: [['tax_filing_status', 'Tax filing status'], ['marital_status', 'Marital status'], ['annual_income_minor', 'Annual adjusted gross income ($)'],
    ['family_size', 'Family size'], ['spouse_agi_minor', 'Annual adjusted gross income — spouse ($)'], ['spouse_federal_debt_minor', 'Spouse federal student loan debt ($)'], ['residence_state', 'State of residence']] },
  { id: 'references', title: 'References · two people at different addresses, no PO Boxes, not living with the client, inside the U.S.', fields: [['ref1_name', 'Reference 1 full name'], ['ref1_phone', 'Reference 1 phone'],
    ['ref1_address', 'Reference 1 permanent address'], ['ref1_relationship', 'Reference 1 relationship'], ['ref2_name', 'Reference 2 full name'], ['ref2_phone', 'Reference 2 phone'], ['ref2_address', 'Reference 2 permanent address'], ['ref2_relationship', 'Reference 2 relationship']] },
  { id: 'exhibit_a', title: 'Exhibit A · fees and draft schedule', fields: [['fee_total_minor', 'Total service fee ($)'], ['monthly_assurance_fee_minor', 'Monthly assurance fee ($)']] },
];

/** How the built-in parts show on a client file of this file type (from the "service_info" grid settings). */
export function builtinView(doc: GridDoc, fileType?: string) {
  const hiddenSec = new Set(doc.options.hidden_sections ?? []); const hiddenFld = new Set(doc.options.hidden_fields ?? []);
  return {
    section: (id: string) => !hiddenSec.has(id) && (!(doc.options[`types_${id}`]?.length) || (!!fileType && doc.options[`types_${id}`].includes(fileType))),
    title: (id: string, d: string) => doc.titles[`sec_${id}`] ?? d,
    field: (k: string) => !hiddenFld.has(k),
    label: (k: string, d: string) => doc.titles[`f_${k}`] ?? d,
  };
}

const slug = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'x_$1').slice(0, 50) || 'field';
type F = { key: string; label: string; type: string; required?: boolean; help?: string; options?: string[]; [k: string]: unknown };
type S = { id: string; title: string; columns?: 1 | 2; file_types?: string[]; fields: F[] };

export function AgreementInfoEditor({ layout, grid, onClose, onSaved }: { layout: { sections: S[]; list_columns?: string[] } | null; grid: GridDoc; onClose: () => void; onSaved: () => void }) {
  const [secs, setSecs] = useState<S[]>(() => structuredClone(layout?.sections ?? []));
  const [g, setG] = useState<GridDoc>(() => structuredClone(grid));
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  const [newSec, setNewSec] = useState(''); const [nf, setNf] = useState<Record<string, { label: string; type: string; options: string }>>({});
  const allKeys = () => new Set(secs.flatMap((s) => s.fields.map((f) => f.key)));
  const draft = (id: string) => nf[id] ?? { label: '', type: 'text', options: '' };
  const updSec = (i: number, p: Partial<S>) => setSecs(secs.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const updFld = (i: number, k: number, p: Partial<F>) => updSec(i, { fields: secs[i].fields.map((f, j) => (j === k ? { ...f, ...p } : f)) });
  const move = <T,>(list: T[], i: number, d: number) => { const j = i + d; if (j < 0 || j >= list.length) return list; const n = [...list]; [n[i], n[j]] = [n[j], n[i]]; return n; };
  const addSection = () => { const t = newSec.trim(); if (!t) return; let id = slug(t).slice(0, 40); const ids = new Set(secs.map((s) => s.id)); let n = 2; while (ids.has(id)) id = `${slug(t).slice(0, 36)}_${n++}`; setSecs([...secs, { id, title: t.slice(0, 80), columns: 2, fields: [] }]); setNewSec(''); };
  const addField = (i: number) => { const x = nf[secs[i].id]; if (!x?.label.trim()) return; const keys = allKeys(); let key = slug(x.label); let n = 2; while (keys.has(key)) key = `${slug(x.label)}_${n++}`;
    updSec(i, { fields: [...secs[i].fields, { key, label: x.label.trim().slice(0, 80), type: x.type, required: false, ...(x.type === 'dropdown' ? { options: x.options.split(',').map((o) => o.trim()).filter(Boolean) } : {}) }] });
    setNf({ ...nf, [secs[i].id]: { label: '', type: 'text', options: '' } }); };
  const opt = (k: string) => g.options[k] ?? []; const setOpt = (k: string, v: string[]) => setG({ ...g, options: { ...g.options, [k]: v } });
  const flip = (k: string, v: string, on: boolean) => setOpt(k, on ? [...opt(k).filter((x) => x !== v), v] : opt(k).filter((x) => x !== v));
  const setTitle = (k: string, v: string, d: string) => { const t = { ...g.titles }; if (v.trim() && v.trim() !== d) t[k] = v.slice(0, 80); else delete t[k]; setG({ ...g, titles: t }); };
  const bad = secs.some((s) => !s.title.trim() || s.fields.some((f) => !f.label.trim() || (f.type === 'dropdown' && !f.options?.length)));
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      if (!secs.length) throw new Error('Keep at least one section of your own (System Designer needs one); hide it if you do not want it shown.');
      const doc = { sections: secs.map((s) => ({ ...s, title: s.title.trim(), ...(s.file_types?.length ? {} : { file_types: undefined }) })), list_columns: (layout?.list_columns ?? []).filter((k) => allKeys().has(k)) };
      const d = await api<any>('/designer/configs', { body: { kind: 'layout', key: 'service_info', scope_level: 'tenant', document: doc } });
      await api(`/designer/configs/${d.id}/publish`, { body: { acknowledge_warnings: true } });
      await publishGrid('service_info', g);
      window.dispatchEvent(new Event('aeth:layout'));
      onSaved();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const typeBoxes = (vals: string[], onFlip: (v: string, on: boolean) => void) => <div className="row wrap small">{FILE_TYPES.map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={vals.includes(k)} onChange={(e) => onFlip(k, e.target.checked)} /> {l}</label>)}</div>;
  return <div className="pdf-modal tabs-editor ai-editor" role="dialog" aria-modal="true" aria-label="Customize Agreement Info">
    <div className="row between wrap"><b>Customize — Agreement Info (for every user and account)</b><span className="row"><button className="btn btn-gold" disabled={busy || bad} onClick={save}>{busy ? 'Saving…' : 'Save for everyone'}</button><button className="btn" onClick={onClose}>Close</button></span></div>
    <p className="small muted">Add, rename, reorder and delete sections and fields. “Show for” limits a section to some file types (none ticked = every file). Deleting or hiding never erases information already saved on a client. A field placed on an approved agreement prints blank once deleted — place another field on it in the Agreement Center. Every change is versioned in System Designer.</p>
    <ErrorNote error={err} />
    <h4>Your sections</h4>
    {secs.map((s, i) => <fieldset key={s.id} className="custom-section"><legend className="row wrap">
        <input aria-label="Section name" maxLength={80} value={s.title} onChange={(e) => updSec(i, { title: e.target.value })} style={{ minWidth: 320 }} />
        <button className="btn sm btn-ghost" aria-label={`Move ${s.title} up`} disabled={i === 0} onClick={() => setSecs(move(secs, i, -1))}>↑</button>
        <button className="btn sm btn-ghost" aria-label={`Move ${s.title} down`} disabled={i === secs.length - 1} onClick={() => setSecs(move(secs, i, 1))}>↓</button>
        <button className="btn sm btn-ghost" onClick={() => { if (window.confirm(`Delete the section “${s.title}” and its ${s.fields.length} field(s) for everyone? Values already saved stay in the client records.`)) setSecs(secs.filter((_, j) => j !== i)); }}>Delete section</button></legend>
      <small className="muted">Show for:</small>{typeBoxes(s.file_types ?? [], (v, on) => updSec(i, { file_types: on ? [...(s.file_types ?? []), v] : (s.file_types ?? []).filter((x) => x !== v) }))}
      <table className="table compact"><thead><tr><th /><th>Field name</th><th>Type</th><th>Choices (dropdown, comma separated)</th><th>Help</th><th /></tr></thead>
        <tbody>{s.fields.map((f, k) => <tr key={f.key}>
          <td className="nowrap"><button className="btn sm btn-ghost" aria-label={`Move ${f.label} up`} disabled={k === 0} onClick={() => updSec(i, { fields: move(s.fields, k, -1) })}>↑</button><button className="btn sm btn-ghost" aria-label={`Move ${f.label} down`} disabled={k === s.fields.length - 1} onClick={() => updSec(i, { fields: move(s.fields, k, 1) })}>↓</button></td>
          <td><input aria-label="Field name" maxLength={80} value={f.label} onChange={(e) => updFld(i, k, { label: e.target.value })} /></td>
          <td><select aria-label={`Type of ${f.label}`} value={f.type} onChange={(e) => updFld(i, k, { type: e.target.value, ...(e.target.value === 'dropdown' && !f.options?.length ? { options: ['Option 1'] } : {}) })}>{[...TYPES, ...(TYPES.some(([t]) => t === f.type) ? [] : [[f.type, f.type] as [string, string]])].map(([t, l]) => <option key={t} value={t}>{l}</option>)}</select></td>
          <td>{f.type === 'dropdown' || f.type === 'multi_select' ? <input aria-label={`Choices of ${f.label}`} value={(f.options ?? []).join(', ')} onChange={(e) => updFld(i, k, { options: e.target.value.split(',').map((o) => o.trim()).filter(Boolean) })} /> : <small className="muted">—</small>}</td>
          <td><input aria-label={`Help for ${f.label}`} maxLength={200} value={f.help ?? ''} onChange={(e) => updFld(i, k, { help: e.target.value || undefined })} /></td>
          <td><button className="btn sm btn-ghost" onClick={() => { if (window.confirm(`Delete the field “${f.label}” for everyone? Values already saved stay in the client records.`)) updSec(i, { fields: s.fields.filter((_, j) => j !== k) }); }}>Delete</button></td>
        </tr>)}</tbody></table>
      <div className="row wrap"><Field label="New field"><input aria-label={`New field in ${s.title}`} maxLength={80} value={nf[s.id]?.label ?? ''} onChange={(e) => setNf({ ...nf, [s.id]: { ...draft(s.id), label: e.target.value } })} /></Field>
        <Field label="Type"><select aria-label={`New field type in ${s.title}`} value={nf[s.id]?.type ?? 'text'} onChange={(e) => setNf({ ...nf, [s.id]: { ...draft(s.id), type: e.target.value } })}>{TYPES.map(([t, l]) => <option key={t} value={t}>{l}</option>)}</select></Field>
        {nf[s.id]?.type === 'dropdown' && <Field label="Choices (comma separated)"><input aria-label={`New field choices in ${s.title}`} value={nf[s.id]?.options ?? ''} onChange={(e) => setNf({ ...nf, [s.id]: { ...nf[s.id], options: e.target.value } })} /></Field>}
        <button className="btn sm" disabled={!nf[s.id]?.label?.trim() || (nf[s.id]?.type === 'dropdown' && !nf[s.id]?.options?.trim())} onClick={() => addField(i)}>+ Add field</button></div>
    </fieldset>)}
    <div className="row wrap"><Field label="New section"><input aria-label="New section name" maxLength={80} value={newSec} placeholder="e.g. Co-signer, Employment, Bank statements" onChange={(e) => setNewSec(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addSection(); }} /></Field>
      <button className="btn btn-gold" disabled={!newSec.trim()} onClick={addSection}>+ Add section</button></div>
    <h4>Built-in sections</h4>
    <p className="small muted">These collect the Student Loans Solutions agreement's own information. Rename the heading, choose which file types show them, or hide them; rename or hide their fields.</p>
    {BUILTIN_SECTIONS.map((b) => { const hidden = opt('hidden_sections').includes(b.id); return <fieldset key={b.id} className={`custom-section${hidden ? ' muted' : ''}`}><legend className="row wrap">
        <input aria-label={`Heading of ${b.title}`} maxLength={80} value={g.titles[`sec_${b.id}`] ?? b.title} onChange={(e) => setTitle(`sec_${b.id}`, e.target.value, b.title)} style={{ minWidth: 320 }} />
        <label className="check"><input type="checkbox" checked={!hidden} onChange={(e) => flip('hidden_sections', b.id, !e.target.checked)} /> {hidden ? 'Hidden' : 'Shown'}</label></legend>
      <small className="muted">Show for:</small>{typeBoxes(opt(`types_${b.id}`), (v, on) => flip(`types_${b.id}`, v, on))}
      <div className="form-grid">{b.fields.map(([k, d]) => { const off = opt('hidden_fields').includes(k); return <Field key={k} label={d}><span className="row">
        <input aria-label={`Name of ${d}`} maxLength={80} value={g.titles[`f_${k}`] ?? d} onChange={(e) => setTitle(`f_${k}`, e.target.value, d)} disabled={off} />
        <label className="check small"><input type="checkbox" checked={!off} onChange={(e) => flip('hidden_fields', k, !e.target.checked)} /> {off ? 'hidden' : 'shown'}</label></span></Field>; })}</div>
    </fieldset>; })}
    {bad && <p className="bad-text small">Every section and field needs a name, and every dropdown at least one choice.</p>}
  </div>;
}
