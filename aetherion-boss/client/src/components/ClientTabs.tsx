/**
 * Customizable client-file tabs (owner request 2026-12-06: "edit the system to delete or add tabs and fields as needed").
 * The super admin renames, reorders, hides and adds tabs on the client file; settings are a System Designer document
 * (kind "tabs", key "clientfile": versioned, published, can be rolled back in System Designer → Tabs). A tab added here
 * holds custom fields of the client record (one System Designer section per tab), so it can be filled by agents, searched,
 * reported on and placed on agreements like any other field. Built-in tabs can be hidden but not deleted (their data stays).
 */
import { useState } from 'react';
import { api } from '../api';
import { ErrorNote, Field, Empty } from './ui';
import { CustomFieldsPanel, type Layout } from './CustomFields';

export type TabRow = { view: string; label: string; defaultLabel: string; hidden?: boolean; order: number; builtin: boolean };
/** Same rule as the server's section ids, but with dashes (tab paths allow letters, digits and dashes). */
export const tabSlug = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(\d)/, 't-$1').slice(0, 40) || 'tab';
const sectionOf = (layout: Layout | null, view: string) => layout?.sections.find((s) => s.id.replace(/_/g, '-') === view.slice(2)) ?? null;

/** Merge the built-in tabs with the published settings (labels, hidden, order) and the tabs the super admin added. */
export function applyClientTabs(builtin: [string, string][], items: { path: string; label?: string; hidden?: boolean; order?: number }[] | undefined): TabRow[] {
  const by = new Map((items ?? []).map((i) => [i.path, i]));
  const rows: TabRow[] = builtin.map(([k, t], i) => { const s = by.get(`/cf/${k}`); return { view: k, label: s?.label ?? t, defaultLabel: t, hidden: s?.hidden, order: s?.order ?? i * 10, builtin: true }; });
  for (const i of items ?? []) if (i.path.startsWith('/cf/x-')) rows.push({ view: i.path.slice(4), label: i.label ?? 'New tab', defaultLabel: i.label ?? 'New tab', hidden: i.hidden, order: i.order ?? 900, builtin: false });
  return rows.sort((a, b) => a.order - b.order);
}

export function TabsEditor({ rows, onClose, onSaved }: { rows: TabRow[]; onClose: () => void; onSaved: () => void }) {
  const [list, setList] = useState(rows.map((r) => ({ ...r })));
  const [name, setName] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= list.length) return; const n = [...list]; [n[i], n[j]] = [n[j], n[i]]; setList(n); };
  const add = () => {
    const label = name.trim(); if (!label) return;
    let view = `x-${tabSlug(label)}`; let k = 2; while (list.some((r) => r.view === view)) view = `x-${tabSlug(label)}-${k++}`;
    setList([...list, { view, label, defaultLabel: label, order: 0, builtin: false }]); setName('');
  };
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const items = list.map((r, i) => ({ path: `/cf/${r.view}`, ...(r.label.trim() && (r.label.trim() !== r.defaultLabel || !r.builtin) ? { label: r.label.trim().slice(0, 40) } : {}), ...(r.hidden ? { hidden: true } : {}), order: i * 10 }));
      const d = await api('/designer/configs', { body: { kind: 'tabs', key: 'clientfile', scope_level: 'tenant', document: { items } } });
      await api(`/designer/configs/${d.id}/publish`, { body: { acknowledge_warnings: true } });
      onSaved();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return <div className="pdf-modal tabs-editor" role="dialog" aria-modal="true" aria-label="Customize client tabs">
    <div className="row between"><b>Customize the client tabs</b><span className="row"><button className="btn btn-gold" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save for everyone'}</button><button className="btn" onClick={onClose}>Cancel</button></span></div>
    <p className="small muted">Rename, reorder (↑ ↓), add or delete tabs. Changes apply to every user's client file. Deleting a built-in tab removes it for everyone but keeps its information, so it can be restored here. Every change is versioned — undo it in System Designer → Tabs.</p>
    <ErrorNote error={err} />
    <div style={{ overflow: 'auto' }}><table className="table compact"><thead><tr><th>Order</th><th>Tab name</th><th>Shown</th><th /></tr></thead>
      <tbody>{list.map((r, i) => <tr key={r.view} className={r.hidden ? 'muted' : ''}>
        <td className="nowrap"><button className="btn sm btn-ghost" aria-label={`Move ${r.label} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button><button className="btn sm btn-ghost" aria-label={`Move ${r.label} down`} disabled={i === list.length - 1} onClick={() => move(i, 1)}>↓</button></td>
        <td><input aria-label={`Name of the ${r.defaultLabel} tab`} maxLength={40} value={r.label} onChange={(e) => setList(list.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />{r.builtin ? r.label !== r.defaultLabel && <small className="muted"> (was {r.defaultLabel})</small> : <small className="muted"> custom tab</small>}</td>
        <td><label className="check"><input type="checkbox" checked={!r.hidden} onChange={(e) => setList(list.map((x, j) => (j === i ? { ...x, hidden: !e.target.checked } : x)))} /> {r.hidden ? 'Hidden' : 'Shown'}</label></td>
        <td>{!r.builtin ? <button className="btn sm btn-ghost" onClick={() => { if (window.confirm(`Delete the “${r.label}” tab? Its fields and the values already entered are kept (System Designer → Modules & Fields).`)) setList(list.filter((_, j) => j !== i)); }}>Delete tab</button>
          : r.hidden ? <button className="btn sm btn-ghost" onClick={() => setList(list.map((x, j) => (j === i ? { ...x, hidden: false } : x)))}>Restore</button>
          : <button className="btn sm btn-ghost" onClick={() => { if (window.confirm(`Delete the “${r.label}” tab for everyone? It disappears from every client file; the information in it is kept and the tab can be restored here at any time.`)) setList(list.map((x, j) => (j === i ? { ...x, hidden: true } : x))); }}>Delete tab</button>}</td>
      </tr>)}</tbody></table></div>
    <div className="row"><Field label="New tab"><input aria-label="New tab name" maxLength={40} placeholder="e.g. Spouse, Employment, Co-signer" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} /></Field><button className="btn" disabled={!name.trim()} onClick={add}>+ Add tab</button></div>
  </div>;
}

const TYPES: [string, string][] = [['text', 'Text'], ['long_text', 'Long text'], ['number', 'Number'], ['currency', 'Money ($)'], ['percentage', 'Percent'], ['date', 'Date'], ['boolean', 'Yes / No'], ['dropdown', 'Dropdown'], ['email', 'Email'], ['phone', 'Phone']];

/** A tab the super admin added: its own fields (a section of the client record's custom fields), editable by agents. */
export function CustomTab({ view, label, layout, record, canEdit, canDesign, save, onChanged }: {
  view: string; label: string; layout: Layout | null; record: { custom?: Record<string, any> }; canEdit: boolean; canDesign: boolean;
  save: (custom: Record<string, any>) => Promise<unknown>; onChanged: () => void;
}) {
  const sec = sectionOf(layout, view);
  const [f, setF] = useState<{ label: string; type: string; options: string } | null>(null); const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const own: Layout | null = layout && sec ? { ...layout, sections: [sec] } : null;
  const refresh = () => { window.dispatchEvent(new Event('aeth:layout')); onChanged(); };
  const addField = async () => {
    if (!f) return; setBusy(true); setErr(null);
    try {
      await api('/agreements/field-catalog/custom', { body: { module: 'leads', section: sec?.title ?? label, label: f.label.trim(), type: f.type, ...(f.type === 'dropdown' ? { options: f.options.split(',').map((x) => x.trim()).filter(Boolean) } : {}) } });
      setF(null); refresh();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const rename = async (key: string, cur: string) => { const n = window.prompt('New field name:', cur)?.trim(); if (!n || n === cur) return; try { await api(`/agreements/field-catalog/custom/cf_leads_${key}`, { method: 'PATCH', body: { label: n } }); refresh(); } catch (e) { setErr(e); } };
  const remove = async (key: string, cur: string) => { if (!window.confirm(`Delete the field “${cur}”? Values already saved are kept in the client's history.`)) return; try { await api(`/agreements/field-catalog/custom/cf_leads_${key}`, { method: 'DELETE' }); refresh(); } catch (e) { setErr(e); } };
  return <div className="slf-pane">
    <p className="slf-hint">{label}: fields added for this tab. {canDesign ? 'Add, rename or delete fields here; they can also be placed on agreements in the template builder.' : ''}</p>
    {own && own.sections[0].fields.length ? <CustomFieldsPanel layout={own} record={record} canEdit={canEdit} save={save} /> : <Empty>No fields in this tab yet.{canDesign ? ' Add the first one below.' : ''}</Empty>}
    {canDesign && sec && sec.fields.length > 0 && <p className="small">Fields: {sec.fields.map((x) => <span key={x.key} className="cf-chip">{x.label} <button className="btn-link" aria-label={`Rename ${x.label}`} onClick={() => rename(x.key, x.label)}>✎</button><button className="btn-link" aria-label={`Delete ${x.label}`} onClick={() => remove(x.key, x.label)}>×</button></span>)}</p>}
    {canDesign && (f ? <div className="note"><div className="form-grid">
      <Field label="Field name"><input aria-label="Field name" autoFocus maxLength={80} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
      <Field label="Type"><select aria-label="Field type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{TYPES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Field>
      {f.type === 'dropdown' && <Field label="Choices (comma separated)"><input aria-label="Choices" value={f.options} onChange={(e) => setF({ ...f, options: e.target.value })} /></Field>}
    </div><div className="row"><button className="btn btn-gold" disabled={busy || !f.label.trim() || (f.type === 'dropdown' && !f.options.trim())} onClick={addField}>Add field</button><button className="btn btn-ghost" onClick={() => setF(null)}>Cancel</button></div></div>
      : <button className="btn sm" onClick={() => setF({ label: '', type: 'text', options: '' })}>+ Add field to this tab</button>)}
    <ErrorNote error={err} />
  </div>;
}
