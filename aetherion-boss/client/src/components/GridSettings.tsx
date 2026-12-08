/**
 * Customizable client-file tables (owner request 2026-12-06: "fully customizable so I can edit and delete any field in the
 * tab … for every account and user"). The super admin renames, reorders and hides columns, renames section titles, edits
 * dropdown choices, and adds / renames / deletes custom fields — for everyone. Saved as a System Designer document (kind
 * "grid"), versioned and published like the client tabs, so every change can be rolled back in System Designer.
 * Only users who may change the system design (the super admin) see the ⚙ Customize button; everyone sees the result.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api';
import { ErrorNote, Field } from './ui';
import { layoutFields, type Layout } from './CustomFields';

export type GridDoc = { columns: { key: string; label?: string; hidden?: boolean; order?: number }[]; titles: Record<string, string>; options: Record<string, string[]> };
export type ColDef = { key: string; label: string; hidden?: boolean };
const EMPTY: GridDoc = { columns: [], titles: {}, options: {} };

/** The published settings for one table (empty until the super admin saves some). */
export function useGrid(key: string) {
  const [doc, setDoc] = useState<GridDoc>(EMPTY); const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    api<any>(`/designer/effective/grid/${key}`).then((r) => { if (live) setDoc({ ...EMPTY, ...(r.effective ?? {}) }); }).catch(() => { if (live) setDoc(EMPTY); });
    return () => { live = false; };
  }, [key, n]);
  return { doc, reload: () => setN((x) => x + 1) };
}

/** Columns in the saved order with the saved names; new built-in columns appear at the end, hidden ones are flagged. */
export function arrangeColumns(defs: ColDef[], doc: GridDoc): (ColDef & { defaultLabel: string; shown: boolean })[] {
  const by = new Map(doc.columns.map((c) => [c.key, c]));
  return defs.map((d, i) => { const s = by.get(d.key); return { ...d, defaultLabel: d.label, label: s?.label ?? d.label, shown: s ? !s.hidden : !d.hidden, order: s?.order ?? 500 + i }; })
    .sort((a, b) => a.order - b.order).map(({ order: _o, ...c }) => c);
}
/** Save a table's settings for everyone (super admin only; versioned in System Designer). */
export async function publishGrid(key: string, document: GridDoc) {
  const d = await api('/designer/configs', { body: { kind: 'grid', key, scope_level: 'tenant', document } });
  await api(`/designer/configs/${d.id}/publish`, { body: { acknowledge_warnings: true } });
}
export const gridTitle = (doc: GridDoc, key: string, fallback: string) => doc.titles[key] ?? fallback;
export const gridOptions = (doc: GridDoc, key: string, fallback: string[]) => (doc.options[key]?.length ? doc.options[key] : fallback);

const TYPES: [string, string][] = [['text', 'Text'], ['long_text', 'Long text'], ['number', 'Number'], ['currency', 'Money ($)'], ['percentage', 'Percent'], ['date', 'Date'], ['boolean', 'Yes / No'], ['dropdown', 'Dropdown'], ['email', 'Email'], ['phone', 'Phone']];

/** The ⚙ Customize window. `fields` lets the super admin add, rename and delete the custom fields of a module (they also
 *  become columns). Built-in columns can be renamed, moved and hidden, never deleted, so no saved data is lost. */
export function GridEditor({ gridKey, title, defs, doc, titles, options, fields, newColumns, extra, onClose, onSaved }: {
  /** more settings for this page shown at the top (e.g. base plans, client tabs) */
  extra?: ReactNode;
  gridKey: string; title: string; defs: ColDef[]; doc: GridDoc;
  titles?: [string, string][]; options?: [string, string, string[]][];
  /** the super admin may create columns of their own (key "x_…"), filled in per row on the table */
  newColumns?: boolean;
  fields?: { module: 'debts' | 'leads' | 'service_info'; section: string; layout: Layout | null; onChanged: () => void };
  onClose: () => void; onSaved: () => void;
}) {
  const [cols, setCols] = useState(() => arrangeColumns(defs, doc));
  const [tt, setTt] = useState<Record<string, string>>(() => Object.fromEntries((titles ?? []).map(([k, d]) => [k, doc.titles[k] ?? d])));
  const [opts, setOpts] = useState<Record<string, string>>(() => Object.fromEntries((options ?? []).map(([k, , d]) => [k, gridOptions(doc, k, d).join('\n')])));
  const [nf, setNf] = useState({ label: '', type: 'text', options: '' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  // a field added or deleted below shows up as a column right away
  const [newCol, setNewCol] = useState('');
  const addColumn = () => {
    const label = newCol.trim().slice(0, 60); if (!label) return;
    const base = `x_${label.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'field'}`;
    let key = base; let n = 2; while (cols.some((c) => c.key === key)) key = `${base}_${n++}`;
    setCols([...cols, { key, label, defaultLabel: label, shown: true }]); setNewCol('');
  };
  useEffect(() => { setCols((cur) => { const keep = cur.filter((c) => c.key.startsWith('x_') || defs.some((d) => d.key === c.key)); const add = defs.filter((d) => !d.key.startsWith('x_') && !cur.some((c) => c.key === d.key)).map((d) => ({ ...d, defaultLabel: d.label, shown: true })); return [...keep, ...add]; }); }, [defs]);
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= cols.length) return; const n = [...cols]; [n[i], n[j]] = [n[j], n[i]]; setCols(n); };
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const document = {
        // a created column ("x_…") always keeps its name in the settings — that is where it is defined
        columns: cols.map((c, i) => ({ key: c.key, ...(c.label.trim() && (c.key.startsWith('x_') || c.label.trim() !== c.defaultLabel) ? { label: c.label.trim().slice(0, 60) } : {}), ...(c.shown ? {} : { hidden: true }), order: i * 10 })),
        titles: Object.fromEntries((titles ?? []).filter(([k, d]) => tt[k]?.trim() && tt[k].trim() !== d).map(([k]) => [k, tt[k].trim().slice(0, 80)])),
        // settings not edited in this window (e.g. the Add loan form's removed fields) are kept as they are
        options: { ...Object.fromEntries(Object.entries(doc.options).filter(([k]) => !(options ?? []).some(([o]) => o === k))),
          ...Object.fromEntries((options ?? []).map(([k]) => [k, opts[k].split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 80)]).filter(([, v]) => (v as string[]).length)) },
      };
      await publishGrid(gridKey, document);
      onSaved();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const fieldCall = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); window.dispatchEvent(new Event('aeth:layout')); fields!.onChanged(); } catch (e) { setErr(e); } };
  const addField = () => fieldCall(async () => {
    await api('/agreements/field-catalog/custom', { body: { module: fields!.module, section: fields!.section, label: nf.label.trim(), type: nf.type,
      ...(nf.type === 'dropdown' ? { options: nf.options.split(',').map((x) => x.trim()).filter(Boolean) } : {}) } });
    setNf({ label: '', type: 'text', options: '' });
  });
  const renameField = (key: string, cur: string) => { const n = window.prompt('New field name:', cur)?.trim(); if (n && n !== cur) fieldCall(() => api(`/agreements/field-catalog/custom/cf_${fields!.module}_${key}`, { method: 'PATCH', body: { label: n } })); };
  const deleteField = (key: string, cur: string) => { if (window.confirm(`Delete the field “${cur}” for everyone? Values already saved stay in the record history.`)) fieldCall(() => api(`/agreements/field-catalog/custom/cf_${fields!.module}_${key}`, { method: 'DELETE' })); };
  return <div className="pdf-modal tabs-editor grid-editor" role="dialog" aria-modal="true" aria-label={`Customize ${title}`}>
    <div className="row between wrap"><b>Customize — {title}</b><span className="row"><button className="btn btn-gold" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save for everyone'}</button><button className="btn" onClick={onClose}>Close</button></span></div>
    <p className="small muted">Rename, reorder (↑ ↓) and show or hide columns, rename the headings, edit the dropdown choices, and add, rename or delete fields. Changes apply to every account and every user. Built-in columns can be hidden but not deleted, so no data is lost. Every change is versioned in System Designer.</p>
    <ErrorNote error={err} />
    {extra}
    {(cols.length > 0 || newColumns) && <h4>{newColumns && !defs.some((d) => !d.key.startsWith('x_')) ? 'Fields' : 'Columns'}</h4>}
    {cols.length > 0 && <div style={{ overflow: 'auto', maxHeight: '40vh' }}><table className="table compact"><thead><tr><th>Order</th><th>Column name</th><th>Shown</th></tr></thead>
      <tbody>{cols.map((c, i) => <tr key={c.key} className={c.shown ? '' : 'muted'}>
        <td className="nowrap"><button className="btn sm btn-ghost" aria-label={`Move ${c.label} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button><button className="btn sm btn-ghost" aria-label={`Move ${c.label} down`} disabled={i === cols.length - 1} onClick={() => move(i, 1)}>↓</button></td>
        <td><input aria-label={`Name of the ${c.defaultLabel} column`} maxLength={60} value={c.label} onChange={(e) => setCols(cols.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />{c.label !== c.defaultLabel && <small className="muted"> (was {c.defaultLabel})</small>}</td>
        <td><label className="check"><input type="checkbox" checked={c.shown} onChange={(e) => setCols(cols.map((x, j) => (j === i ? { ...x, shown: e.target.checked } : x)))} /> {c.shown ? 'Shown' : 'Hidden'}</label>
          {c.key.startsWith('x_') && <button className="btn sm btn-ghost" aria-label={`Delete the ${c.label} field`} onClick={() => { if (window.confirm(`Delete the field “${c.label}” for everyone? (Values typed in it are kept in the records but no longer shown.)`)) setCols(cols.filter((_, j) => j !== i)); }}>Delete</button>}</td>
      </tr>)}</tbody></table></div>}
    {newColumns && <div className="row wrap"><Field label="New field (becomes a column)"><input aria-label="New column field name" maxLength={60} value={newCol} placeholder="e.g. Qualifies?, Notes, Recommended" onChange={(e) => setNewCol(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addColumn(); }} /></Field>
      <button className="btn" disabled={!newCol.trim()} onClick={addColumn}>+ New field</button><small className="muted">Then Save for everyone. Each row gets a box to type its value.</small></div>}
    {titles?.length ? <><h4>Headings</h4><div className="form-grid">{titles.map(([k, d]) => <Field key={k} label={d}><input aria-label={`Heading ${d}`} maxLength={80} value={tt[k]} onChange={(e) => setTt({ ...tt, [k]: e.target.value })} /></Field>)}</div></> : null}
    {options?.length ? <><h4>Dropdown choices</h4>{options.map(([k, l]) => <Field key={k} label={`${l} — one choice per line`}><textarea aria-label={`${l} choices`} rows={6} value={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: e.target.value })} /></Field>)}</> : null}
    {fields && <><h4>Fields</h4>
      <p className="small muted">Fields you add here appear on every loan (Edit) and as columns. Rename or delete them at any time; that change is saved right away.</p>
      {layoutFields(fields.layout).length ? <table className="table compact"><tbody>{layoutFields(fields.layout).map((f) => <tr key={f.key}><td>{f.label} <small className="muted">{f.type}</small></td>
        <td className="nowrap"><button className="btn sm btn-ghost" onClick={() => renameField(f.key, f.label)}>Rename</button><button className="btn sm btn-ghost" onClick={() => deleteField(f.key, f.label)}>Delete</button></td></tr>)}</tbody></table> : <p className="small muted">No added fields yet.</p>}
      <div className="row wrap"><Field label="New field"><input aria-label="New field name" maxLength={80} value={nf.label} onChange={(e) => setNf({ ...nf, label: e.target.value })} placeholder="e.g. PSLF employer, Servicer account #" /></Field>
        <Field label="Type"><select aria-label="New field type" value={nf.type} onChange={(e) => setNf({ ...nf, type: e.target.value })}>{TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
        {nf.type === 'dropdown' && <Field label="Choices (comma separated)"><input aria-label="New field choices" value={nf.options} onChange={(e) => setNf({ ...nf, options: e.target.value })} /></Field>}
        <button className="btn" disabled={!nf.label.trim() || (nf.type === 'dropdown' && !nf.options.trim())} onClick={addField}>+ Add field</button></div></>}
  </div>;
}
