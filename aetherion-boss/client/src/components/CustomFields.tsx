/** Renders the custom fields an administrator configured for a built-in module (System Designer → Modules & Fields).
 *  The server validates every value against the same published layout; this only renders and collects input. */
import { useEffect, useState } from 'react';
import { api } from '../api';

export type LayoutField = { key: string; label: string; type: string; required?: boolean; help?: string; options?: string[]; min?: number; max?: number; formula?: string; budget_group?: 'income' | 'expense' };
/** Built-in modules that accept custom fields (System Designer → Modules & Fields). */
export type LayoutModule = 'leads' | 'accounts' | 'service_info' | 'debts' | 'budget';
export type Layout = { sections: { id: string; title: string; columns?: 1 | 2; fields: LayoutField[] }[]; list_columns?: string[] };

const cache = new Map<string, Promise<Layout | null>>();
window.addEventListener('aeth:layout', () => cache.clear());
/** The published layout for a module (null when the module has no custom fields). */
export function useLayout(module: LayoutModule) {
  const [layout, setLayout] = useState<Layout | null>(null);
  useEffect(() => {
    if (!cache.has(module)) cache.set(module, api<any>(`/designer/effective/layout/${module}`).then((r) => (r.effective?.sections?.length ? r.effective : null)).catch(() => null));
    let live = true; cache.get(module)!.then((l) => { if (live) setLayout(l); });
    return () => { live = false; };
  }, [module]);
  return layout;
}
export const layoutFields = (l: Layout | null) => (l ? l.sections.flatMap((s) => s.fields) : []);

export function formatValue(f: LayoutField, v: unknown): string {
  if (v === undefined || v === null || v === '') return '—';
  if (f.type === 'boolean') return v ? 'Yes' : 'No';
  if (f.type === 'currency' && typeof v === 'number') return v.toLocaleString(undefined, { style: 'currency', currency: 'USD' });
  if (f.type === 'percentage' && typeof v === 'number') return `${v}%`;
  if (Array.isArray(v)) return v.join(', ');
  return String(v);
}

function Input({ f, value, onChange, disabled }: { f: LayoutField; value: any; onChange: (v: any) => void; disabled?: boolean }) {
  const common = { 'aria-label': f.label, disabled };
  switch (f.type) {
    case 'formula': return <output className="muted">{formatValue(f, value)}</output>;
    case 'long_text': return <textarea {...common} rows={3} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'boolean': return <input {...common} type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />;
    case 'dropdown': return <select {...common} value={value ?? ''} onChange={(e) => onChange(e.target.value)}><option value="">— select —</option>{f.options?.map((o) => <option key={o}>{o}</option>)}</select>;
    case 'multi_select': return <select {...common} multiple value={value ?? []} onChange={(e) => onChange([...e.target.selectedOptions].map((o) => o.value))}>{f.options?.map((o) => <option key={o}>{o}</option>)}</select>;
    case 'number': case 'currency': case 'percentage': return <input {...common} type="number" step="any" min={f.min} max={f.max} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'date': return <input {...common} type="date" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'time': return <input {...common} type="time" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'datetime': return <input {...common} type="datetime-local" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'email': return <input {...common} type="email" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'phone': return <input {...common} type="tel" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'url': return <input {...common} type="url" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    default: return <input {...common} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
  }
}

/** Editable sections. `errors` are the per-field messages the server returned (error.details). */
export function CustomFieldsForm({ layout, value, onChange, errors, disabled }: { layout: Layout; value: Record<string, any>; onChange: (v: Record<string, any>) => void; errors?: Record<string, string>; disabled?: boolean }) {
  return <div className="custom-sections">{layout.sections.map((s) => (
    <fieldset key={s.id} className="custom-section">
      <legend>{s.title}</legend>
      <div className={s.columns === 1 ? 'stack' : 'form-grid'}>
        {s.fields.map((f) => <label key={f.key} className="field">
          <span>{f.label}{f.required && ' *'}</span>
          <Input f={f} value={value[f.key]} disabled={disabled} onChange={(v) => onChange({ ...value, [f.key]: v })} />
          {errors?.[f.key] ? <small className="err" role="alert">{errors[f.key]}</small> : f.help ? <small>{f.help}</small> : null}
        </label>)}
      </div>
    </fieldset>))}</div>;
}

/** Only the custom values the user changed (formulas are computed by the server). */
export function changedCustom(layout: Layout | null, before: Record<string, any>, after: Record<string, any>) {
  return Object.fromEntries(layoutFields(layout).filter((f) => f.type !== 'formula' && JSON.stringify(before?.[f.key] ?? '') !== JSON.stringify(after?.[f.key] ?? '')).map((f) => [f.key, after[f.key]]));
}

/** Per-field messages from a server validation error, or a single general message. */
export const fieldErrors = (e: any): Record<string, string> =>
  e?.details && typeof e.details === 'object' && !Array.isArray(e.details) ? e.details : { _: e?.message ?? 'Save failed' };

/** Panel with view + edit for one record's custom fields. */
export function CustomFieldsPanel({ layout, record, canEdit, save }: { layout: Layout | null; record: { custom?: Record<string, any> }; canEdit: boolean; save: (custom: Record<string, any>) => Promise<unknown> }) {
  const [edit, setEdit] = useState<Record<string, any> | null>(null); const [errors, setErrors] = useState<Record<string, string>>(); const [msg, setMsg] = useState('');
  if (!layout) return null;
  const submit = async () => {
    setErrors(undefined); setMsg('');
    try { await save(changedCustom(layout, record.custom ?? {}, edit!)); setEdit(null); setMsg('Saved'); } catch (e) { setErrors(fieldErrors(e)); }
  };
  if (edit) return <div className="stack">
    <CustomFieldsForm layout={layout} value={edit} onChange={setEdit} errors={errors} />
    {errors?._ && <small className="err" role="alert">{errors._}</small>}
    <div className="row"><button className="btn btn-gold sm" onClick={submit}>Save</button><button className="btn btn-ghost sm" onClick={() => { setEdit(null); setErrors(undefined); }}>Cancel</button></div>
  </div>;
  return <div className="custom-sections">
    {layout.sections.map((s) => <fieldset key={s.id} className="custom-section"><legend>{s.title}</legend>
      <dl className="cf-kv">{s.fields.map((f) => <div key={f.key}><dt>{f.label}</dt><dd>{formatValue(f, record.custom?.[f.key])}</dd></div>)}</dl></fieldset>)}
    {msg && <small className="ok-text" role="status">{msg}</small>}
    {canEdit && <button className="btn sm" onClick={() => setEdit({ ...(record.custom ?? {}) })}>Edit</button>}
  </div>;
}
