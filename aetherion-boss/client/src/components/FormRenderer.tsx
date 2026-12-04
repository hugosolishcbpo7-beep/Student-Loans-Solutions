import { useEffect, useState } from 'react';
import { api } from '../api';
import { Badge } from './ui';

export interface FieldDef { key: string; label: string; type: string; required?: boolean; options?: string[]; internal_only?: boolean; formula?: string; default?: unknown }
export interface EntityDef { label: string; plural: string; title_field: string; fields: FieldDef[]; statuses?: string[] }
export interface FormDef { entity: string; title: string; customer_facing?: boolean; save_and_resume?: boolean; steps: { title: string; fields: { key: string; visible_if?: { field: string; op: string; value?: unknown }; help?: string }[] }[] }

const test = (c: any, d: Record<string, unknown>) => {
  const v = d[c.field];
  switch (c.op) { case 'eq': return String(v ?? '') === String(c.value); case 'neq': return String(v ?? '') !== String(c.value); case 'gt': return Number(v) > Number(c.value); case 'gte': return Number(v) >= Number(c.value);
    case 'lt': return Number(v) < Number(c.value); case 'lte': return Number(v) <= Number(c.value); case 'contains': return String(v ?? '').includes(String(c.value)); case 'empty': return !v; case 'not_empty': return !!v; }
  return true;
};

export function FieldInput({ f, value, onChange }: { f: FieldDef; value: any; onChange: (v: any) => void }) {
  const common = { id: `f-${f.key}`, 'aria-label': f.label };
  switch (f.type) {
    case 'long_text': case 'address': return <textarea {...common} value={value ?? ''} onChange={(e) => onChange(e.target.value)} rows={3} />;
    case 'number': case 'currency': case 'percentage': return <input {...common} type="number" step="any" value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />;
    case 'date': return <input {...common} type="date" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'time': return <input {...common} type="time" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'datetime': return <input {...common} type="datetime-local" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'boolean': return <input {...common} type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />;
    case 'dropdown': return <select {...common} value={value ?? ''} onChange={(e) => onChange(e.target.value)}><option value="">—</option>{f.options?.map((o) => <option key={o}>{o}</option>)}</select>;
    case 'multi_select': return <select {...common} multiple value={value ?? []} onChange={(e) => onChange([...e.target.selectedOptions].map((o) => o.value))}>{f.options?.map((o) => <option key={o}>{o}</option>)}</select>;
    case 'email': return <input {...common} type="email" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'url': return <input {...common} type="url" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'phone': return <input {...common} type="tel" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'formula': return <output className="formula">{value ?? '= ' + f.formula}</output>;
    case 'signature': return <input {...common} placeholder="Type full legal name to sign" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    default: return <input {...common} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
  }
}

/** Renders a published (or draft, in preview) form against its entity. Submits to the real records API unless preview. */
export function FormRenderer({ entityKey, entity, form, preview, onSaved }: { entityKey: string; entity: EntityDef; form?: FormDef | null; preview?: boolean; onSaved?: (r: any) => void }) {
  const draftKey = `aeth.formdraft.${entityKey}.${form?.title ?? 'default'}`;
  const steps: FormDef['steps'] = form?.steps ?? [{ title: entity.label, fields: entity.fields.map((f) => ({ key: f.key })) }];
  const [data, setData] = useState<Record<string, any>>(() => { if (!form?.save_and_resume || preview) return {}; try { return JSON.parse(localStorage.getItem(draftKey) ?? '{}'); } catch { return {}; } });
  const [step, setStep] = useState(0); const [errors, setErrors] = useState<Record<string, string>>({}); const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (form?.save_and_resume && !preview) try { localStorage.setItem(draftKey, JSON.stringify(data)); } catch { /* storage unavailable */ } }, [data]);  
  const fieldsOf = (i: number) => steps[i].fields.filter((sf) => !sf.visible_if || test(sf.visible_if, data)).map((sf) => ({ sf, def: entity.fields.find((f) => f.key === sf.key) })).filter((x) => x.def && !(form?.customer_facing && x.def.internal_only));
  const submit = async () => {
    if (preview) { setMsg('Preview only — nothing saved.'); return; }
    setErrors({}); setMsg(null);
    try { const r = await api(`/records/${entityKey}`, { body: { data } }); setData({}); setStep(0); try { localStorage.removeItem(draftKey); } catch { /* */ } setMsg('Saved.' + (r.workflow_runs?.length ? ` ${r.workflow_runs.length} workflow(s) ran.` : '')); onSaved?.(r); }
    catch (e: any) { if (e.details && typeof e.details === 'object') { setErrors(e.details); const first = steps.findIndex((s) => s.fields.some((f) => e.details[f.key])); if (first >= 0) setStep(first); } setMsg(e.message); }
  };
  return (
    <div className="form-renderer">
      <div className="steps">{steps.map((s, i) => <button key={i} className={`step ${i === step ? 'active' : ''}`} onClick={() => setStep(i)}>{i + 1}. {s.title}</button>)}</div>
      <div className="form-grid">
        {fieldsOf(step).map(({ sf, def }) => (
          <label key={def!.key} className={`field ${errors[def!.key] ? 'invalid' : ''}`}>
            <span>{def!.label}{def!.required && ' *'}{def!.internal_only && <Badge tone="warn">internal</Badge>}</span>
            <FieldInput f={def!} value={data[def!.key]} onChange={(v) => setData({ ...data, [def!.key]: v })} />
            {sf.help && <small>{sf.help}</small>}
            {errors[def!.key] && <small className="err">{errors[def!.key]}</small>}
          </label>))}
      </div>
      <div className="row">
        {step > 0 && <button className="btn" onClick={() => setStep(step - 1)}>Back</button>}
        {step < steps.length - 1 ? <button className="btn btn-gold" onClick={() => setStep(step + 1)}>Next</button> : <button className="btn btn-gold" onClick={submit}>{preview ? 'Submit (preview)' : 'Submit'}</button>}
        {form?.save_and_resume && !preview && <span className="muted small">Progress saved on this device</span>}
      </div>
      {msg && <p className="muted">{msg}</p>}
    </div>
  );
}

/** Dashboard widget rendered from real report data. */
export function Widget({ w }: { w: any }) {
  const [rows, setRows] = useState<any[] | null>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const group = w.group_by ?? ({ leads: 'status', tasks: 'status', payments: 'state', ai_tasks: 'status', workflow_runs: 'status', audit: 'action', records: 'status', journal_lines: 'account' } as any)[w.source];
    const qs = new URLSearchParams({ source: w.source, group_by: group, ...(w.entity ? { entity: w.entity } : {}) });
    api(`/reports/run?${qs}`).then((r) => setRows(r.rows)).catch((e) => setErr(e.message));
  }, [w.source, w.group_by, w.entity]);
  const total = (rows ?? []).reduce((s, r) => s + Number(r.value), 0);
  const max = Math.max(1, ...(rows ?? []).map((r) => Number(r.value)));
  return (
    <div className="widget">
      <div className="widget-title">{w.title}</div>
      {err ? <small className="err">{err}</small> : rows === null ? <small className="muted">loading…</small> :
        w.type === 'metric' ? <div className="widget-metric">{total}</div> :
        w.type === 'chart' || w.type === 'status' ? <div className="bars">{rows.map((r) => <div key={r.label} className="bar-row"><span className="bar-label">{r.label}</span><div className="bar-track"><div className="bar" style={{ width: `${(Number(r.value) / max) * 100}%` }} /></div><span className="bar-val">{r.value}</span></div>)}</div> :
        <table className="table compact"><tbody>{rows.map((r) => <tr key={r.label}><td>{r.label}</td><td>{r.value}</td></tr>)}</tbody></table>}
    </div>
  );
}
