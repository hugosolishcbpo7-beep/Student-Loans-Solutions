import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, PageHeader, Panel, statusTone, useLoad } from '../components/ui';
import { FormRenderer, Widget, type EntityDef } from '../components/FormRenderer';
import { Globe } from '../components/Globe';
import { CustomFieldsForm } from '../components/CustomFields';
import { NAV, applyTabs } from '../nav';

const KINDS = [
  ['layout', 'Modules & Fields'], ['tabs', 'Tabs'], ['plans', 'Enrollment Plans'], ['entity', 'Data Model'], ['form', 'Forms'], ['workflow', 'Workflows'], ['module', 'Modules'], ['workspace', 'Workspaces'],
  ['dashboard', 'Dashboards'], ['report', 'Reports'], ['navigation', 'Navigation'], ['branding', 'Branding'], ['scene', '3D Scenes'],
] as const;
type Kind = (typeof KINDS)[number][0];

const TEMPLATES: Record<Kind, any> = {
  layout: { sections: [{ id: 'additional', title: 'Additional information', columns: 2, fields: [] }], list_columns: [] },
  tabs: { items: [] },
  plans: { plans: [{ key: 'standard_24', name: 'Standard 24 months', program: 'debt_settlement', term_months: 24, fee_pct: 25, active: true }], custodial_accounts: [] },
  entity: { label: 'New entity', plural: 'New entities', title_field: 'name', statuses: ['open', 'closed'], fields: [{ key: 'name', label: 'Name', type: 'text', required: true, searchable: true }] },
  form: { entity: '', title: 'New form', customer_facing: false, save_and_resume: false, steps: [{ title: 'Details', fields: [] }] },
  workflow: { name: 'New workflow', enabled: true, max_retries: 1, trigger: { event: 'record.created' }, steps: [{ id: 'notify_team', type: 'notify', message: 'A record was created' }] },
  module: { name: 'New module', description: '', entities: [], forms: [], workflows: [], reports: [], active: true },
  workspace: { name: 'New workspace', description: '', order: 0, modules: [], dashboards: [], default_path: '/', roles: [] },
  dashboard: { name: 'New dashboard', widgets: [{ id: 'leads_by_status', type: 'chart', title: 'Leads by status', source: 'leads', group_by: 'status', x: 0, y: 0, w: 6, h: 3 }] },
  report: { name: 'New report', source: 'leads', group_by: 'source', metric: 'count' },
  navigation: { items: [{ label: 'CRM', path: '/crm', group: 'Business' }] },
  branding: { product_name: 'Aetherion BOSS', tagline: '', colors: { gold: '#d4a73a', cyan: '#28e0ff', blue: '#1f6bff', navy: '#0a1430', background: '#03060f' }, font_display: 'Cinzel', animation_intensity: 0.8 },
  scene: { globe: { color: '#c9a043', metalness: 1, roughness: 0.28 }, rotation_speed: 0.06, show_labels: true, node_scale: 1, rings: [{ radius: 1.45, tilt_deg: 18, speed: 0.25, color: '#d4a73a' }, { radius: 1.75, tilt_deg: -32, speed: -0.16, color: '#28e0ff' }] },
};

export default function Designer() {
  const { can, tenantId, reloadBranding } = useApp();
  const [kind, setKind] = useState<Kind>('layout');
  const roles = useLoad(() => (can('users.manage') && tenantId ? api('/tenant/roles') : Promise.resolve([])), [tenantId]);
  const list = useLoad(() => api(`/designer/configs?kind=${kind}`), [kind, tenantId]);
  const meta = useLoad(() => api('/designer/meta'));
  const [sel, setSel] = useState<{ key: string; doc: any; scope_level: string; scope_id?: string | null; id?: string; status?: string } | null>(null);
  const [err, setErr] = useState<unknown>(null); const [check, setCheck] = useState<any>(null); const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { setSel(null); setCheck(null); setErr(null); }, [kind]);

  const startNew = () => { setSel({ key: kind === 'layout' ? 'leads' : kind === 'tabs' ? 'main' : kind === 'plans' ? 'enrollment' : '', doc: structuredClone(TEMPLATES[kind]), scope_level: 'tenant' }); setCheck(null); setMsg(null); };
  const open = (c: any) => { setSel({ key: c.key, doc: structuredClone(c.document), scope_level: c.scope_level === 'platform' ? 'tenant' : c.scope_level, scope_id: c.scope_id, id: c.id, status: c.status }); setCheck(null); setMsg(c.scope_level === 'platform' ? 'Platform default — saving creates a tenant-level override (inheritance).' : null); };
  const body = () => ({ kind, key: sel!.key, scope_level: sel!.scope_level, ...(sel!.scope_level !== 'tenant' && sel!.scope_id ? { scope_id: sel!.scope_id } : {}), document: sel!.doc });
  const validate = async () => { setErr(null); try { setCheck(await api('/designer/validate', { body: body() })); } catch (e) { setErr(e); setCheck(null); } };
  const saveDraft = async () => { setErr(null); try { const d = await api('/designer/configs', { body: body() }); setSel({ ...sel!, id: d.id, status: 'draft' }); setMsg(`Draft v${d.version} saved.`); list.reload(); return d; } catch (e) { setErr(e); } };
  const publish = async (ack = false) => {
    setErr(null);
    try {
      const d = sel!.status === 'draft' && sel!.id ? { id: sel!.id } : await saveDraft(); if (!d) return;
      const r = await api(`/designer/configs/${d.id}/publish`, { body: { acknowledge_warnings: ack } });
      setSel({ ...sel!, id: r.config.id, status: 'published' }); setMsg(`Published v${r.config.version}.`); list.reload();
      if (kind === 'branding') reloadBranding();
      if (kind === 'tabs') window.dispatchEvent(new Event('aeth:tabs'));
      if (kind === 'layout') window.dispatchEvent(new Event('aeth:layout'));
    } catch (e: any) { if (e.code === 'acknowledgement_required') { if (confirm(`Publishing has consequences:\n\n${e.details.warnings.join('\n')}\n\nNo data will be deleted. Continue?`)) return publish(true); } else setErr(e); }
  };

  return (
    <div>
      <PageHeader glyph="designer" title="System Designer" subtitle="Configure the operating system without code: structured, validated, versioned, tenant-aware" />
      {!tenantId && <div className="error-note">Select a tenant (top bar) to design its environment. Platform defaults are read-only here.</div>}
      <div className="designer">
        <nav className="designer-kinds">{KINDS.map(([k, label]) => <button key={k} aria-pressed={k === kind} className={`kind ${k === kind ? 'active' : ''}`} onClick={() => setKind(k)}>{label}</button>)}</nav>
        <aside className="designer-list">
          <div className="row between"><b>{KINDS.find((k) => k[0] === kind)![1]}</b>{can('designer.write') && tenantId && <button className="btn sm btn-gold" onClick={startNew}>New</button>}</div>
          {list.data?.length === 0 && <Empty>Nothing yet.</Empty>}
          {list.data?.map((c: any) => <button key={c.id} className={`list-item ${sel?.key === c.key ? 'active' : ''}`} onClick={() => open(c)}>
            <span>{kind === 'layout' ? (LAYOUT_MODULE_NAMES[c.key] ?? c.key) : kind === 'plans' ? 'Enrollment plans' : kind === 'tabs' ? (c.scope_level === 'role' ? `Role: ${(roles.data ?? []).find((r: any) => r.id === c.scope_id)?.name ?? 'role'}` : 'Everyone') : c.document?.label ?? c.document?.name ?? c.document?.title ?? c.document?.product_name ?? c.key}</span>
            <small>{c.key} · v{c.version}{c.latest_version > c.version ? ` (draft v${c.latest_version})` : ''} · {c.scope_level}</small>
            <Badge tone={statusTone(c.status)}>{c.status}</Badge></button>)}
        </aside>
        <section className="designer-main">
          {!sel ? <Empty>Select an item or create a new one.</Empty> : <>
            <div className="row wrap">
              {kind === 'layout' ? <Field label="Module"><select aria-label="Module" value={sel.key} disabled={!!sel.id} onChange={(e) => setSel({ ...sel, key: e.target.value, doc: e.target.value === 'budget' ? { sections: [{ id: 'budget_lines', title: 'Budget lines', columns: 2, fields: [] }], list_columns: [] } : sel.doc })}>
                {Object.entries(LAYOUT_MODULE_NAMES).map(([k, t]) => <option key={k} value={k} disabled={!sel.id && list.data?.some((c: any) => c.key === k)}>{t}</option>)}</select></Field>
                : kind === 'tabs' || kind === 'plans' ? null
                : <Field label="Key (permanent identifier)"><input value={sel.key} disabled={!!sel.id && sel.status !== undefined && list.data?.some((c: any) => c.key === sel.key)} onChange={(e) => setSel({ ...sel, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} placeholder="e.g. enrollment" /></Field>}
              {kind === 'layout' ? <p className="muted small">Custom fields apply to everyone in this tenant and are enforced by the server on every save.</p>
                : kind === 'tabs' ? <>
                  <Field label="Applies to"><select aria-label="Applies to" value={sel.scope_level === 'role' ? sel.scope_id ?? '' : ''} disabled={!!sel.id} onChange={(e) => setSel({ ...sel, scope_level: e.target.value ? 'role' : 'tenant', scope_id: e.target.value || null })}>
                    <option value="">Everyone in this tenant</option>{(roles.data ?? []).map((r: any) => <option key={r.id} value={r.id}>Role: {r.name}</option>)}</select></Field>
                  <p className="muted small">A role's settings are applied on top of the tenant's. Hiding a tab changes the menu only; permissions still decide what each person can open.</p></>
                : kind === 'plans' ? <p className="muted small">Plans offered on every client's Enrollment screen in this tenant.</p>
                : <Field label="Scope"><select aria-label="Scope level" value={sel.scope_level} onChange={(e) => setSel({ ...sel, scope_level: e.target.value })}>{(meta.data?.scopes ?? []).filter((s: string) => s !== 'platform').map((s: string) => <option key={s}>{s}</option>)}</select></Field>}
            </div>
            <Builder kind={kind} doc={sel.doc} setDoc={(doc) => setSel({ ...sel, doc })} fieldTypes={meta.data?.field_types ?? []} module={sel.key} />
            <ErrorNote error={err} />
            {check && <div className={`check-result ${check.problems.length ? 'bad' : 'ok'}`}>
              <b>{check.problems.length ? 'Dependency problems' : 'Valid'}</b>
              {check.problems.map((p: string) => <div key={p}>✗ {p}</div>)}{check.warnings.map((w: string) => <div key={w}>⚠ {w}</div>)}</div>}
            {msg && <p className="muted">{msg}</p>}
            {can('designer.write') && tenantId && <div className="row sticky-actions">
              <button className="btn" onClick={validate}>Validate</button>
              <button className="btn" onClick={saveDraft} disabled={!sel.key}>Save draft</button>
              {can('designer.publish') && <button className="btn btn-gold" onClick={() => publish()} disabled={!sel.key}>Publish</button>}
              {kind === 'entity' && sel.status === 'published' && <Link className="btn btn-ghost" to={`/records/${sel.key}`}>Open records →</Link>}
            </div>}
          </>}
        </section>
        <aside className="designer-side">
          {sel && <Preview kind={kind} doc={sel.doc} />}
          {sel?.key && <History kind={kind} k={sel.key} onRestored={() => { list.reload(); setMsg('Restored as a new published version.'); }} />}
        </aside>
      </div>
    </div>
  );
}

/** Built-in screens that accept custom fields (System Designer → Modules & Fields). */
const LAYOUT_MODULE_NAMES: Record<string, string> = { leads: 'Client file — contact & Additional Information', service_info: 'Client file — Agreement Info', debts: 'Client file — Debts & Loans',
  budget: 'Client file — Budget lines (income / expense)', accounts: 'Accounts' };

function Builder({ kind, doc, setDoc, fieldTypes, module }: { kind: Kind; doc: any; setDoc: (d: any) => void; fieldTypes: string[]; module?: string }) {
  const up = (patch: any) => setDoc({ ...doc, ...patch });
  const entities = useLoad(() => api('/designer/configs?kind=entity'), []);
  const pubEntities = (entities.data ?? []).filter((e: any) => e.status === 'published');
  switch (kind) {
    case 'layout': return <LayoutBuilder doc={doc} up={up} budget={module === 'budget'} />;
    case 'tabs': return <TabsBuilder doc={doc} up={up} />;
    case 'plans': return <PlansBuilder doc={doc} up={up} />;
    case 'entity': return <EntityBuilder doc={doc} up={up} fieldTypes={fieldTypes} entities={pubEntities} />;
    case 'form': {
      const ent = pubEntities.find((e: any) => e.key === doc.entity)?.document as EntityDef | undefined;
      return <div className="stack">
        <div className="row wrap">
          <Field label="Entity"><select aria-label="Entity" value={doc.entity} onChange={(e) => up({ entity: e.target.value })}><option value="">—</option>{pubEntities.map((e: any) => <option key={e.key} value={e.key}>{e.document.label}</option>)}</select></Field>
          <Field label="Title"><input value={doc.title} onChange={(e) => up({ title: e.target.value })} /></Field>
          <label className="check"><input type="checkbox" checked={doc.customer_facing} onChange={(e) => up({ customer_facing: e.target.checked })} /> Customer-facing (hides internal fields)</label>
          <label className="check"><input type="checkbox" checked={doc.save_and_resume} onChange={(e) => up({ save_and_resume: e.target.checked })} /> Save and resume</label>
        </div>
        {doc.steps.map((s: any, si: number) => (
          <Panel key={si} title={<input className="inline" value={s.title} onChange={(e) => { const steps = [...doc.steps]; steps[si] = { ...s, title: e.target.value }; up({ steps }); }} />}
            actions={<button className="btn btn-ghost sm" onClick={() => up({ steps: doc.steps.filter((_: any, i: number) => i !== si) })}>Remove step</button>}>
            {s.fields.map((f: any, fi: number) => <div key={fi} className="row wrap field-row">
              <b>{ent?.fields.find((x) => x.key === f.key)?.label ?? f.key}</b>
              <label className="check"><input type="checkbox" checked={!!f.visible_if} onChange={(e) => { const steps = structuredClone(doc.steps); steps[si].fields[fi].visible_if = e.target.checked ? { field: ent?.fields[0]?.key ?? '', op: 'eq', value: '' } : undefined; up({ steps }); }} /> Conditional</label>
              {f.visible_if && <>
                <select aria-label="Condition field" value={f.visible_if.field} onChange={(e) => { const steps = structuredClone(doc.steps); steps[si].fields[fi].visible_if.field = e.target.value; up({ steps }); }}>{ent?.fields.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
                <select aria-label="Condition operator" value={f.visible_if.op} onChange={(e) => { const steps = structuredClone(doc.steps); steps[si].fields[fi].visible_if.op = e.target.value; up({ steps }); }}>{['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'empty', 'not_empty'].map((o) => <option key={o}>{o}</option>)}</select>
                <input value={f.visible_if.value ?? ''} onChange={(e) => { const steps = structuredClone(doc.steps); steps[si].fields[fi].visible_if.value = e.target.value; up({ steps }); }} />
              </>}
              <button className="btn btn-ghost sm" onClick={() => { const steps = structuredClone(doc.steps); steps[si].fields.splice(fi, 1); up({ steps }); }}>×</button>
            </div>)}
            {ent && <select aria-label="Add a field" value="" onChange={(e) => { if (!e.target.value) return; const steps = structuredClone(doc.steps); steps[si].fields.push({ key: e.target.value }); up({ steps }); }}>
              <option value="">+ Add field…</option>{ent.fields.filter((x) => !doc.steps.some((st: any) => st.fields.some((y: any) => y.key === x.key))).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>}
          </Panel>))}
        <button className="btn" onClick={() => up({ steps: [...doc.steps, { title: `Step ${doc.steps.length + 1}`, fields: [] }] })}>+ Add step</button>
      </div>;
    }
    case 'workflow': return <WorkflowBuilder doc={doc} up={up} entities={pubEntities} />;
    case 'branding': return <div className="form-grid">
      <Field label="Product name"><input value={doc.product_name} onChange={(e) => up({ product_name: e.target.value })} /></Field>
      <Field label="Tagline"><input value={doc.tagline ?? ''} onChange={(e) => up({ tagline: e.target.value })} /></Field>
      {['gold', 'cyan', 'blue', 'navy', 'background'].map((c) => <Field key={c} label={`Color · ${c}`}><input type="color" value={doc.colors?.[c] ?? '#000000'} onChange={(e) => up({ colors: { ...doc.colors, [c]: e.target.value } })} /></Field>)}
      <Field label="Display font"><select aria-label="Display font" value={doc.font_display ?? 'Cinzel'} onChange={(e) => up({ font_display: e.target.value })}>{['Cinzel', 'Inter', 'system'].map((f) => <option key={f}>{f}</option>)}</select></Field>
      <Field label={`Animation intensity ${doc.animation_intensity ?? 0.8}`}><input type="range" min={0} max={1} step={0.05} value={doc.animation_intensity ?? 0.8} onChange={(e) => up({ animation_intensity: Number(e.target.value) })} /></Field>
    </div>;
    case 'scene': return <div className="stack">
      <div className="form-grid">
        <Field label="Globe color"><input type="color" value={doc.globe?.color ?? '#c9a043'} onChange={(e) => up({ globe: { ...doc.globe, color: e.target.value } })} /></Field>
        <Field label={`Metalness ${doc.globe?.metalness ?? 1}`}><input type="range" min={0} max={1} step={0.02} value={doc.globe?.metalness ?? 1} onChange={(e) => up({ globe: { ...doc.globe, metalness: Number(e.target.value) } })} /></Field>
        <Field label={`Roughness ${doc.globe?.roughness ?? 0.28}`}><input type="range" min={0} max={1} step={0.02} value={doc.globe?.roughness ?? 0.28} onChange={(e) => up({ globe: { ...doc.globe, roughness: Number(e.target.value) } })} /></Field>
        <Field label={`Rotation ${doc.rotation_speed ?? 0.06}`}><input type="range" min={0} max={0.6} step={0.01} value={doc.rotation_speed ?? 0.06} onChange={(e) => up({ rotation_speed: Number(e.target.value) })} /></Field>
        <Field label={`Node scale ${doc.node_scale ?? 1}`}><input type="range" min={0.3} max={3} step={0.1} value={doc.node_scale ?? 1} onChange={(e) => up({ node_scale: Number(e.target.value) })} /></Field>
        <label className="check"><input type="checkbox" checked={doc.show_labels ?? true} onChange={(e) => up({ show_labels: e.target.checked })} /> Show labels</label>
      </div>
      <h4>Orbital rings</h4>
      {(doc.rings ?? []).map((r: any, i: number) => { const set = (p: any) => { const rings = [...doc.rings]; rings[i] = { ...r, ...p }; up({ rings }); }; return (
        <div key={i} className="row wrap field-row"><b>Ring {i + 1}</b>
          <label>Radius <input type="number" step={0.05} min={1.1} max={4} value={r.radius} onChange={(e) => set({ radius: Number(e.target.value) })} /></label>
          <label>Tilt° <input type="number" min={-90} max={90} value={r.tilt_deg} onChange={(e) => set({ tilt_deg: Number(e.target.value) })} /></label>
          <label>Speed <input type="number" step={0.05} min={-2} max={2} value={r.speed} onChange={(e) => set({ speed: Number(e.target.value) })} /></label>
          <input type="color" value={r.color} onChange={(e) => set({ color: e.target.value })} aria-label="Ring color" />
          <button className="btn btn-ghost sm" onClick={() => up({ rings: doc.rings.filter((_: any, j: number) => j !== i) })}>×</button></div>); })}
      {(doc.rings?.length ?? 0) < 8 && <button className="btn" onClick={() => up({ rings: [...(doc.rings ?? []), { radius: 2.4, tilt_deg: 0, speed: 0.1, color: '#28e0ff' }] })}>+ Add ring</button>}
    </div>;
    case 'dashboard': return <DashboardBuilder doc={doc} up={up} entities={pubEntities} />;
    case 'report': return <ReportBuilder doc={doc} up={up} entities={pubEntities} />;
    default: return <JsonEditor doc={doc} setDoc={setDoc} />;
  }
}

function EntityBuilder({ doc, up, fieldTypes, entities }: { doc: any; up: (p: any) => void; fieldTypes: string[]; entities: any[] }) {
  const setF = (i: number, p: any) => { const fields = [...doc.fields]; fields[i] = { ...fields[i], ...p }; up({ fields }); };
  const move = (i: number, d: number) => { const f = [...doc.fields]; const [x] = f.splice(i, 1); f.splice(i + d, 0, x); up({ fields: f }); };
  return <div className="stack">
    <div className="row wrap">
      <Field label="Label"><input value={doc.label} onChange={(e) => up({ label: e.target.value })} /></Field>
      <Field label="Plural"><input value={doc.plural} onChange={(e) => up({ plural: e.target.value })} /></Field>
      <Field label="Title field"><select aria-label="Title field" value={doc.title_field} onChange={(e) => up({ title_field: e.target.value })}>{doc.fields.map((f: any) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></Field>
      <Field label="Statuses (comma-separated, first = initial)"><input value={(doc.statuses ?? []).join(', ')} onChange={(e) => up({ statuses: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></Field>
    </div>
    <table className="table compact fields-table"><thead><tr><th /><th>Key</th><th>Label</th><th>Type</th><th>Req</th><th>Uniq</th><th>Search</th><th>Internal</th><th>Options / formula / reference</th><th /></tr></thead>
      <tbody>{doc.fields.map((f: any, i: number) => <tr key={i}>
        <td><button className="btn btn-ghost sm" disabled={!i} onClick={() => move(i, -1)}>↑</button><button className="btn btn-ghost sm" disabled={i === doc.fields.length - 1} onClick={() => move(i, 1)}>↓</button></td>
        <td><input value={f.key} onChange={(e) => setF(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} /></td>
        <td><input value={f.label} onChange={(e) => setF(i, { label: e.target.value })} /></td>
        <td><select aria-label="Field type" value={f.type} onChange={(e) => setF(i, { type: e.target.value })}>{fieldTypes.map((t) => <option key={t}>{t}</option>)}</select></td>
        {(['required', 'unique', 'searchable', 'internal_only'] as const).map((k) => <td key={k}><input type="checkbox" checked={!!f[k]} onChange={(e) => setF(i, { [k]: e.target.checked })} /></td>)}
        <td>{['dropdown', 'multi_select'].includes(f.type) ? <input placeholder="Option A, Option B" value={(f.options ?? []).join(', ')} onChange={(e) => setF(i, { options: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} />
          : f.type === 'formula' ? <input placeholder="balance * fee_pct / 100" value={f.formula ?? ''} onChange={(e) => setF(i, { formula: e.target.value })} />
          : f.type === 'reference' ? <select aria-label="Related entity" value={f.ref_entity ?? ''} onChange={(e) => setF(i, { ref_entity: e.target.value })}><option value="">—</option>{entities.map((x) => <option key={x.key}>{x.key}</option>)}</select>
          : ['number', 'currency', 'percentage'].includes(f.type) ? <span className="row"><input type="number" placeholder="min" value={f.min ?? ''} onChange={(e) => setF(i, { min: e.target.value === '' ? undefined : Number(e.target.value) })} /><input type="number" placeholder="max" value={f.max ?? ''} onChange={(e) => setF(i, { max: e.target.value === '' ? undefined : Number(e.target.value) })} /></span> : null}</td>
        <td><button className="btn btn-ghost sm" onClick={() => up({ fields: doc.fields.filter((_: any, j: number) => j !== i) })}>×</button></td>
      </tr>)}</tbody></table>
    <button className="btn" onClick={() => up({ fields: [...doc.fields, { key: `field_${doc.fields.length + 1}`, label: `Field ${doc.fields.length + 1}`, type: 'text' }] })}>+ Add field</button>
    <p className="muted small">Removing a field never deletes stored values; changing a field's type is blocked once published (add a new field instead).</p>
  </div>;
}

const STEP_TYPES = ['condition', 'set_status', 'set_field', 'create_task', 'notify', 'require_approval'];
function WorkflowBuilder({ doc, up, entities }: { doc: any; up: (p: any) => void; entities: any[] }) {
  const setS = (i: number, p: any) => { const steps = [...doc.steps]; steps[i] = { ...steps[i], ...p }; up({ steps }); };
  const blank = (type: string, n: number): any => ({ id: `step_${n}`, type, ...(type === 'condition' ? { condition: { field: '', op: 'eq', value: '' }, on_false: 'stop' } : type === 'set_status' ? { status: '' } : type === 'set_field' ? { field: 'field', value: '' } : type === 'create_task' ? { title: 'Follow up', due_in_hours: 24 } : type === 'notify' ? { message: 'Notification' } : { summary: 'Approval required' }) });
  return <div className="stack">
    <div className="row wrap">
      <Field label="Name"><input value={doc.name} onChange={(e) => up({ name: e.target.value })} /></Field>
      <Field label="Trigger"><select aria-label="Trigger event" value={doc.trigger.event} onChange={(e) => up({ trigger: { ...doc.trigger, event: e.target.value } })}>{['record.created', 'record.updated', 'lead.created', 'manual'].map((t) => <option key={t}>{t}</option>)}</select></Field>
      {doc.trigger.event.startsWith('record') || doc.trigger.event === 'manual' ? <Field label="Entity"><select aria-label="Trigger entity" value={doc.trigger.entity ?? ''} onChange={(e) => up({ trigger: { ...doc.trigger, entity: e.target.value || undefined } })}><option value="">—</option>{entities.map((x) => <option key={x.key}>{x.key}</option>)}</select></Field> : null}
      <Field label="Retries per step"><input type="number" min={0} max={5} value={doc.max_retries} onChange={(e) => up({ max_retries: Number(e.target.value) })} /></Field>
      <label className="check"><input type="checkbox" checked={doc.enabled} onChange={(e) => up({ enabled: e.target.checked })} /> Enabled</label>
    </div>
    <ol className="wf-steps">{doc.steps.map((s: any, i: number) => <li key={i} className="wf-step">
      <div className="row wrap"><Badge tone="gold">{i + 1}</Badge>
        <input value={s.id} onChange={(e) => setS(i, { id: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} aria-label="Step id" />
        <select aria-label="Step type" value={s.type} onChange={(e) => { const steps = [...doc.steps]; steps[i] = { ...blank(e.target.value, i + 1), id: s.id }; up({ steps }); }}>{STEP_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
        {s.type === 'condition' && <>if <input placeholder="field" value={s.condition.field} onChange={(e) => setS(i, { condition: { ...s.condition, field: e.target.value } })} />
          <select aria-label="Condition operator" value={s.condition.op} onChange={(e) => setS(i, { condition: { ...s.condition, op: e.target.value } })}>{['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'empty', 'not_empty'].map((o) => <option key={o}>{o}</option>)}</select>
          <input placeholder="value" value={s.condition.value ?? ''} onChange={(e) => setS(i, { condition: { ...s.condition, value: e.target.value } })} />
          else <select aria-label="When the condition is false" value={s.on_false} onChange={(e) => setS(i, { on_false: e.target.value })}><option value="stop">stop</option><option value="continue">continue</option></select></>}
        {s.type === 'set_status' && <input placeholder="status" value={s.status} onChange={(e) => setS(i, { status: e.target.value })} />}
        {s.type === 'set_field' && <><input placeholder="field" value={s.field} onChange={(e) => setS(i, { field: e.target.value })} />=<input placeholder="value" value={s.value ?? ''} onChange={(e) => setS(i, { value: e.target.value })} /></>}
        {s.type === 'create_task' && <><input placeholder="title" value={s.title} onChange={(e) => setS(i, { title: e.target.value })} />due in <input type="number" min={1} value={s.due_in_hours ?? ''} onChange={(e) => setS(i, { due_in_hours: e.target.value ? Number(e.target.value) : undefined })} />h</>}
        {s.type === 'notify' && <input placeholder="message" value={s.message} onChange={(e) => setS(i, { message: e.target.value })} />}
        {s.type === 'require_approval' && <input placeholder="what needs approval" value={s.summary} onChange={(e) => setS(i, { summary: e.target.value })} />}
        <button className="btn btn-ghost sm" onClick={() => up({ steps: doc.steps.filter((_: any, j: number) => j !== i) })}>×</button>
      </div></li>)}</ol>
    <select aria-label="Add a step" value="" onChange={(e) => e.target.value && up({ steps: [...doc.steps, blank(e.target.value, doc.steps.length + 1)] })}><option value="">+ Add step…</option>{STEP_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
  </div>;
}

function DashboardBuilder({ doc, up, entities }: { doc: any; up: (p: any) => void; entities: any[] }) {
  const sources = useLoad(() => api('/reports/sources'));
  const grid = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const setW = (i: number, p: any) => { const widgets = [...doc.widgets]; widgets[i] = { ...widgets[i], ...p }; up({ widgets }); };
  const onDrop = (e: React.DragEvent) => {
    if (dragging === null || !grid.current) return;
    const r = grid.current.getBoundingClientRect(); const col = Math.max(0, Math.min(11, Math.floor(((e.clientX - r.left) / r.width) * 12))); const row = Math.max(0, Math.floor((e.clientY - r.top) / 70));
    setW(dragging, { x: Math.min(col, 12 - doc.widgets[dragging].w), y: row }); setDragging(null);
  };
  const allSources = [...Object.keys(sources.data ?? {}), 'records'];
  return <div className="stack">
    <Field label="Dashboard name"><input value={doc.name} onChange={(e) => up({ name: e.target.value })} /></Field>
    <p className="muted small">Drag widgets onto the 12-column grid. Resize with the W/H controls. Widgets render live tenant data.</p>
    <div ref={grid} className="dash-grid" onDragOver={(e) => e.preventDefault()} onDrop={onDrop} style={{ height: Math.max(4, ...doc.widgets.map((w: any) => w.y + w.h)) * 70 + 10 }}>
      {doc.widgets.map((w: any, i: number) => <div key={i} className="dash-cell" draggable onDragStart={() => setDragging(i)}
        style={{ left: `${(w.x / 12) * 100}%`, width: `${(w.w / 12) * 100}%`, top: w.y * 70, height: w.h * 70 - 8 }}><Widget w={w} /></div>)}
    </div>
    {doc.widgets.map((w: any, i: number) => <div key={i} className="row wrap field-row">
      <input value={w.title} onChange={(e) => setW(i, { title: e.target.value })} />
      <select aria-label="Widget type" value={w.type} onChange={(e) => setW(i, { type: e.target.value })}>{['metric', 'chart', 'table', 'status', 'list', 'activity', 'kanban', 'network3d'].map((t) => <option key={t}>{t}</option>)}</select>
      <select aria-label="Data source" value={w.source} onChange={(e) => setW(i, { source: e.target.value, group_by: undefined })}>{allSources.map((s) => <option key={s}>{s}</option>)}</select>
      {w.source === 'records' ? <select aria-label="Entity" value={w.entity ?? ''} onChange={(e) => setW(i, { entity: e.target.value, group_by: 'status' })}><option value="">entity…</option>{entities.map((x) => <option key={x.key}>{x.key}</option>)}</select>
        : <select aria-label="Group by" value={w.group_by ?? ''} onChange={(e) => setW(i, { group_by: e.target.value })}><option value="">group by…</option>{sources.data?.[w.source]?.group_by.map((g: string) => <option key={g}>{g}</option>)}</select>}
      W<input type="number" min={1} max={12} value={w.w} onChange={(e) => setW(i, { w: Number(e.target.value) })} /> H<input type="number" min={1} max={8} value={w.h} onChange={(e) => setW(i, { h: Number(e.target.value) })} />
      <button className="btn btn-ghost sm" onClick={() => up({ widgets: doc.widgets.filter((_: any, j: number) => j !== i) })}>×</button></div>)}
    <button className="btn" onClick={() => up({ widgets: [...doc.widgets, { id: `widget_${doc.widgets.length + 1}`, type: 'metric', title: 'Total leads', source: 'leads', group_by: 'status', x: 0, y: Math.max(0, ...doc.widgets.map((w: any) => w.y + w.h)), w: 3, h: 2 }] })}>+ Add widget</button>
  </div>;
}

function ReportBuilder({ doc, up, entities }: { doc: any; up: (p: any) => void; entities: any[] }) {
  const sources = useLoad(() => api('/reports/sources'));
  const [rows, setRows] = useState<any[] | null>(null); const [err, setErr] = useState<unknown>(null);
  const run = () => api(`/reports/run?${new URLSearchParams({ source: doc.source, group_by: doc.group_by, metric: doc.metric, ...(doc.sum_field ? { sum_field: doc.sum_field } : {}), ...(doc.entity ? { entity: doc.entity } : {}) })}`).then((r) => { setRows(r.rows); setErr(null); }).catch(setErr);
  const src = sources.data?.[doc.source];
  return <div className="stack">
    <div className="row wrap">
      <Field label="Name"><input value={doc.name} onChange={(e) => up({ name: e.target.value })} /></Field>
      <Field label="Source"><select aria-label="Data source" value={doc.source} onChange={(e) => up({ source: e.target.value, group_by: '' })}>{[...Object.keys(sources.data ?? {}).filter((s) => ['leads', 'tasks', 'payments', 'journal_lines'].includes(s)), 'records'].map((s) => <option key={s}>{s}</option>)}</select></Field>
      {doc.source === 'records' && <Field label="Entity"><select aria-label="Entity" value={doc.entity ?? ''} onChange={(e) => up({ entity: e.target.value })}><option value="">—</option>{entities.map((x) => <option key={x.key}>{x.key}</option>)}</select></Field>}
      <Field label="Group by">{doc.source === 'records' ? <input value={doc.group_by} onChange={(e) => up({ group_by: e.target.value })} placeholder="field key or status" /> : <select aria-label="Group by" value={doc.group_by} onChange={(e) => up({ group_by: e.target.value })}><option value="">—</option>{src?.group_by.map((g: string) => <option key={g}>{g}</option>)}</select>}</Field>
      <Field label="Metric"><select aria-label="Metric" value={doc.metric} onChange={(e) => up({ metric: e.target.value })}><option>count</option><option>sum</option></select></Field>
      {doc.metric === 'sum' && <Field label="Sum field"><input value={doc.sum_field ?? ''} onChange={(e) => up({ sum_field: e.target.value })} placeholder={src?.sum.join(' | ') ?? 'numeric field'} /></Field>}
      <button className="btn" onClick={run}>Run on live data</button>
    </div>
    <ErrorNote error={err} />
    {rows && <table className="table compact"><thead><tr><th>{doc.group_by}</th><th>{doc.metric}</th></tr></thead><tbody>{rows.map((r) => <tr key={r.label}><td>{r.label}</td><td>{r.value}</td></tr>)}</tbody></table>}
  </div>;
}

function JsonEditor({ doc, setDoc }: { doc: any; setDoc: (d: any) => void }) {
  const [text, setText] = useState(JSON.stringify(doc, null, 2)); const [bad, setBad] = useState<string | null>(null);
  useEffect(() => setText(JSON.stringify(doc, null, 2)), [doc]);
  return <div><p className="muted small">Structured editor — validated against the configuration schema on Validate/Publish.</p>
    <textarea className="code" rows={18} value={text} onChange={(e) => { setText(e.target.value); try { setDoc(JSON.parse(e.target.value)); setBad(null); } catch (x) { setBad((x as Error).message); } }} />
    {bad && <small className="err">{bad}</small>}</div>;
}

function Preview({ kind, doc }: { kind: Kind; doc: any }) {
  const ents = useLoad(() => api('/designer/configs?kind=entity'));
  const ent = useMemo(() => (ents.data ?? []).find((e: any) => e.key === doc.entity && e.status === 'published')?.document, [ents.data, doc.entity]);
  if (kind === 'form') return <Panel title="Live preview">{ent ? <FormRenderer entityKey={doc.entity} entity={ent} form={doc} preview /> : <Empty>Choose a published entity.</Empty>}</Panel>;
  if (kind === 'entity') return <Panel title="Live preview"><FormRenderer entityKey="preview" entity={doc} preview /></Panel>;
  if (kind === 'layout') return <Panel title="Live preview"><LayoutPreview doc={doc} /></Panel>;
  if (kind === 'tabs') return <Panel title="Sidebar preview">{applyTabs(doc.items).map((g) => <div key={g.group} className="nav-group"><div className="nav-group-title">{g.group}</div>{g.items.map((i) => <div key={i.to} className="nav-item">{i.label}</div>)}</div>)}</Panel>;
  if (kind === 'scene') return <Panel title="Live 3D preview"><div style={{ height: 320 }}><Globe nodes={[]} config={doc} /></div></Panel>;
  if (kind === 'branding') return <Panel title="Preview"><div className="brand-preview" style={{ background: doc.colors?.background, borderColor: doc.colors?.gold }}>
    <h2 style={{ color: doc.colors?.gold, fontFamily: doc.font_display === 'system' ? 'system-ui' : doc.font_display }}>{doc.product_name}</h2><p style={{ color: doc.colors?.cyan }}>{doc.tagline}</p>
    <button className="btn" style={{ background: doc.colors?.blue }}>Primary action</button></div></Panel>;
  return null;
}

function History({ kind, k, onRestored }: { kind: Kind; k: string; onRestored: () => void }) {
  const { can } = useApp();
  const h = useLoad(() => api(`/designer/configs/${kind}/${k}/history`), [kind, k]);
  const [cmp, setCmp] = useState<[any, any] | null>(null); const [err, setErr] = useState<unknown>(null);
  const restore = async (id: string) => { try { await api(`/designer/configs/${id}/rollback`, { body: {} }); h.reload(); onRestored(); } catch (e) { setErr(e); } };
  return <Panel title="Version history">
    <ErrorNote error={err} />
    {h.data?.map((v: any, i: number) => <div key={v.id} className="version">
      <div><b>v{v.version}</b> <Badge tone={statusTone(v.status)}>{v.status}</Badge> <small className="muted">{v.scope_level}</small></div>
      <small className="muted">{when(v.created_at)} · {v.author ?? 'system'}{v.note ? ` · ${v.note}` : ''}</small>
      <div className="row">{h.data[i + 1] && <button className="btn btn-ghost sm" onClick={() => setCmp([h.data[i + 1], v])}>Compare with v{h.data[i + 1].version}</button>}
        {can('designer.publish') && v.status !== 'published' && v.tenant_id && <button className="btn sm" onClick={() => restore(v.id)}>Restore</button>}</div>
    </div>)}
    {cmp && <Diff a={cmp[0]} b={cmp[1]} onClose={() => setCmp(null)} />}
  </Panel>;
}

function Diff({ a, b, onClose }: { a: any; b: any; onClose: () => void }) {
  const flat = (o: any, p = ''): Record<string, string> => Object.entries(o ?? {}).reduce((m, [k, v]) => (v && typeof v === 'object' ? { ...m, ...flat(v, `${p}${k}.`) } : { ...m, [`${p}${k}`]: JSON.stringify(v) }), {});
  const fa = flat(a.document), fb = flat(b.document);
  const keys = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].filter((k) => fa[k] !== fb[k]);
  return <div className="diff"><div className="row between"><b>v{a.version} → v{b.version}: {keys.length} change(s)</b><button className="btn btn-ghost sm" onClick={onClose}>×</button></div>
    {keys.map((k) => <div key={k} className="diff-row"><code>{k}</code><span className="del">{fa[k] ?? '∅'}</span><span className="add">{fb[k] ?? '∅'}</span></div>)}</div>;
}

const LAYOUT_TYPES = ['text', 'long_text', 'number', 'currency', 'percentage', 'date', 'time', 'datetime', 'boolean', 'dropdown', 'multi_select', 'email', 'phone', 'url', 'formula'];
const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9_]/g, '_');

function LayoutPreview({ doc }: { doc: any }) {
  const [v, setV] = useState<Record<string, any>>({});
  return doc.sections?.some((s: any) => s.fields.length) ? <CustomFieldsForm layout={doc} value={v} onChange={setV} /> : <Empty>Add fields to see the form.</Empty>;
}

/** Modules & Fields: sections of custom fields for a built-in module, like a CRM layout editor. */
function LayoutBuilder({ doc, up, budget }: { doc: any; up: (p: any) => void; budget?: boolean }) {
  const sections: any[] = doc.sections;
  const setSections = (next: any[]) => { const keys = new Set(next.flatMap((s) => s.fields.map((f: any) => f.key))); up({ sections: next, list_columns: (doc.list_columns ?? []).filter((k: string) => keys.has(k)) }); };
  const setSec = (si: number, p: any) => { const n = structuredClone(sections); n[si] = { ...n[si], ...p }; setSections(n); };
  const setF = (si: number, fi: number, p: any) => { const n = structuredClone(sections); n[si].fields[fi] = { ...n[si].fields[fi], ...p }; setSections(n); };
  const moveSec = (si: number, d: number) => { const n = structuredClone(sections); const [x] = n.splice(si, 1); n.splice(si + d, 0, x); setSections(n); };
  const moveF = (si: number, fi: number, d: number) => { const n = structuredClone(sections); const [x] = n[si].fields.splice(fi, 1); n[si].fields.splice(fi + d, 0, x); setSections(n); };
  const toSection = (si: number, fi: number, to: number) => { const n = structuredClone(sections); const [x] = n[si].fields.splice(fi, 1); n[to].fields.push(x); setSections(n); };
  const allKeys = sections.flatMap((s) => s.fields.map((f: any) => f.key));
  const nextKey = () => { let i = allKeys.length + 1; while (allKeys.includes(`field_${i}`)) i++; return `field_${i}`; };
  const toggleList = (k: string, on: boolean) => up({ list_columns: on ? [...(doc.list_columns ?? []), k].slice(0, 8) : (doc.list_columns ?? []).filter((x: string) => x !== k) });
  return <div className="stack">
    {budget ? <p className="muted small">Each line is a monthly amount on the client's Monthly Budget Analysis. Choose whether it is income or an expense; it is added to the totals, expense % and cash flow. Removing a line never deletes amounts already saved.</p>
      : <p className="muted small">Group custom fields into sections. They appear on the record's form and detail view; tick "List" to show a field as a column in the list (up to 8). Removing a field never deletes stored values; changing a field's type is blocked once published. Client-file fields can also be placed on agreement templates (Agreement Center → template builder).</p>}
    {sections.map((s, si) => <Panel key={si} title={<input className="inline" aria-label="Section title" value={s.title} onChange={(e) => setSec(si, { title: e.target.value })} />}
      actions={<span className="row">
        <select aria-label="Columns" value={s.columns ?? 2} onChange={(e) => setSec(si, { columns: Number(e.target.value) })}><option value={2}>2 columns</option><option value={1}>1 column</option></select>
        <button className="btn btn-ghost sm" aria-label="Move section up" disabled={!si} onClick={() => moveSec(si, -1)}>↑</button>
        <button className="btn btn-ghost sm" aria-label="Move section down" disabled={si === sections.length - 1} onClick={() => moveSec(si, 1)}>↓</button>
        <button className="btn btn-ghost sm" disabled={sections.length === 1} onClick={() => setSections(sections.filter((_, j) => j !== si))}>Remove section</button></span>}>
      {s.fields.length === 0 ? <p className="muted small">No fields in this section yet.</p> :
        <table className="table compact fields-table"><thead><tr><th /><th>Label</th><th>Key</th><th>{budget ? 'Income / expense' : 'Type'}</th><th>Req</th><th>List</th><th>Options / formula / limits</th><th>Help text</th><th>Section</th><th /></tr></thead>
          <tbody>{s.fields.map((f: any, fi: number) => <tr key={fi}>
            <td><button className="btn btn-ghost sm" aria-label="Move field up" disabled={!fi} onClick={() => moveF(si, fi, -1)}>↑</button><button className="btn btn-ghost sm" aria-label="Move field down" disabled={fi === s.fields.length - 1} onClick={() => moveF(si, fi, 1)}>↓</button></td>
            <td><input aria-label="Field label" value={f.label} onChange={(e) => setF(si, fi, { label: e.target.value })} /></td>
            <td><input aria-label="Field key" value={f.key} onChange={(e) => setF(si, fi, { key: slug(e.target.value) })} /></td>
            <td>{budget ? <select aria-label="Income or expense" value={f.budget_group ?? 'expense'} onChange={(e) => setF(si, fi, { budget_group: e.target.value, type: 'currency' })}><option value="income">Income</option><option value="expense">Expense</option></select>
              : <select aria-label="Field type" value={f.type} onChange={(e) => setF(si, fi, { type: e.target.value })}>{LAYOUT_TYPES.map((t) => <option key={t}>{t}</option>)}</select>}</td>
            <td><input type="checkbox" aria-label="Required" checked={!!f.required} onChange={(e) => setF(si, fi, { required: e.target.checked })} /></td>
            <td><input type="checkbox" aria-label="Show in list" checked={(doc.list_columns ?? []).includes(f.key)} onChange={(e) => toggleList(f.key, e.target.checked)} /></td>
            <td>{['dropdown', 'multi_select'].includes(f.type) ? <input aria-label="Options" placeholder="Option A, Option B" value={(f.options ?? []).join(', ')} onChange={(e) => setF(si, fi, { options: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />
              : f.type === 'formula' ? <input aria-label="Formula" placeholder="monthly_income / household_size" value={f.formula ?? ''} onChange={(e) => setF(si, fi, { formula: e.target.value })} />
              : ['number', 'currency', 'percentage'].includes(f.type) ? <span className="row"><input type="number" aria-label="Minimum" placeholder="min" value={f.min ?? ''} onChange={(e) => setF(si, fi, { min: e.target.value === '' ? undefined : Number(e.target.value) })} /><input type="number" aria-label="Maximum" placeholder="max" value={f.max ?? ''} onChange={(e) => setF(si, fi, { max: e.target.value === '' ? undefined : Number(e.target.value) })} /></span> : null}</td>
            <td><input aria-label="Help text" value={f.help ?? ''} onChange={(e) => setF(si, fi, { help: e.target.value || undefined })} /></td>
            <td>{sections.length > 1 && <select aria-label="Move to section" value={si} onChange={(e) => toSection(si, fi, Number(e.target.value))}>{sections.map((x, j) => <option key={j} value={j}>{x.title}</option>)}</select>}</td>
            <td><button className="btn btn-ghost sm" aria-label="Remove field" onClick={() => setSec(si, { fields: s.fields.filter((_: any, j: number) => j !== fi) })}>×</button></td>
          </tr>)}</tbody></table>}
      <button className="btn sm" onClick={() => { const k = nextKey(); setSec(si, { fields: [...s.fields, budget ? { key: k, label: 'New budget line', type: 'currency', budget_group: 'expense' } : { key: k, label: `New field`, type: 'text' }] }); }}>{budget ? '+ Add budget line' : '+ Add field'}</button>
    </Panel>)}
    <button className="btn" disabled={sections.length >= 20} onClick={() => { let i = sections.length + 1; while (sections.some((x) => x.id === `section_${i}`)) i++; setSections([...sections, { id: `section_${i}`, title: `Section ${i}`, columns: 2, fields: [] }]); }}>+ Add section</button>
  </div>;
}

/** Tabs: rename, regroup, reorder and hide sidebar tabs; add links to custom modules. */
function TabsBuilder({ doc, up }: { doc: any; up: (p: any) => void }) {
  const items: any[] = doc.items ?? [];
  const by = new Map(items.map((i) => [i.path, i]));
  const builtIn = NAV.flatMap((g) => g.items.map((i) => ({ path: i.to, def: i.label, defGroup: g.group })));
  const known = new Set(builtIn.map((b) => b.path));
  const rows = [...builtIn, ...items.filter((i) => !known.has(i.path)).map((i) => ({ path: i.path, def: i.label ?? i.path, defGroup: 'Custom', custom: true }))]
    .map((r, idx) => ({ ...r, s: by.get(r.path) ?? {}, idx }))
    .sort((a, b) => (a.s.order ?? a.idx) - (b.s.order ?? b.idx));
  const groups = [...new Set([...NAV.map((g) => g.group), ...items.map((i) => i.group).filter(Boolean)])];
  const write = (list: typeof rows) => up({ items: list.map((r, i) => {
    const o: any = { path: r.path, order: i };
    if (r.s.label && r.s.label !== r.def) o.label = r.s.label; else if ((r as any).custom) o.label = r.s.label ?? r.def;
    if (r.s.group && r.s.group !== r.defGroup) o.group = r.s.group;
    if (r.s.hidden) o.hidden = true;
    return o;
  }) });
  const set = (i: number, p: any) => { const n = rows.map((r) => ({ ...r, s: { ...r.s } })); n[i].s = { ...n[i].s, ...p }; write(n); };
  const move = (i: number, d: number) => { const n = [...rows]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); write(n); };
  const [link, setLink] = useState({ path: '/records/', label: '', group: 'Custom' });
  return <div className="stack">
    <datalist id="tab-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
    <table className="table compact"><thead><tr><th>Order</th><th>Tab</th><th>Label</th><th>Group</th><th>Hidden</th><th /></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r.path}>
        <td><button className="btn btn-ghost sm" aria-label={`Move ${r.def} up`} disabled={!i} onClick={() => move(i, -1)}>↑</button><button className="btn btn-ghost sm" aria-label={`Move ${r.def} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>↓</button></td>
        <td><code>{r.path}</code></td>
        <td><input aria-label={`Label for ${r.def}`} placeholder={r.def} value={r.s.label ?? ''} onChange={(e) => set(i, { label: e.target.value || undefined })} /></td>
        <td><input list="tab-groups" aria-label={`Group for ${r.def}`} placeholder={r.defGroup} value={r.s.group ?? ''} onChange={(e) => set(i, { group: e.target.value || undefined })} /></td>
        <td><input type="checkbox" aria-label={`Hide ${r.def}`} disabled={r.path === '/designer'} title={r.path === '/designer' ? 'The System Designer tab cannot be hidden' : undefined} checked={!!r.s.hidden} onChange={(e) => set(i, { hidden: e.target.checked || undefined })} /></td>
        <td>{(r as any).custom && <button className="btn btn-ghost sm" aria-label={`Remove ${r.def}`} onClick={() => write(rows.filter((_, j) => j !== i))}>×</button>}</td>
      </tr>)}</tbody></table>
    <div className="row wrap"><b>Add a link</b>
      <input aria-label="Link path" value={link.path} onChange={(e) => setLink({ ...link, path: e.target.value.toLowerCase().replace(/[^a-z0-9\-/:]/g, '') })} placeholder="/records/enrollment" />
      <input aria-label="Link label" value={link.label} onChange={(e) => setLink({ ...link, label: e.target.value })} placeholder="Label" />
      <input list="tab-groups" aria-label="Link group" value={link.group} onChange={(e) => setLink({ ...link, group: e.target.value })} />
      <button className="btn sm" disabled={!link.label || link.path.length < 2 || by.has(link.path) || known.has(link.path)} onClick={() => { up({ items: [...items, { path: link.path, label: link.label, group: link.group || 'Custom', order: rows.length }] }); setLink({ path: '/records/', label: '', group: 'Custom' }); }}>Add</button></div>
  </div>;
}

/** Enrollment Plans: the base plans offered on the client file's Enrollment screen, and the custodial accounts. */
function PlansBuilder({ doc, up }: { doc: any; up: (p: any) => void }) {
  const plans: any[] = doc.plans ?? [];
  const setP = (i: number, p: any) => { const n = [...plans]; n[i] = { ...n[i], ...p }; up({ plans: n }); };
  const accounts: string[] = doc.custodial_accounts ?? [];
  return <div className="stack">
    <table className="table compact"><thead><tr><th>Name</th><th>Key</th><th>Program</th><th>Payments</th><th>Fee %</th><th>Description</th><th>Active</th><th /></tr></thead>
      <tbody>{plans.map((p, i) => <tr key={i}>
        <td><input aria-label="Plan name" value={p.name} onChange={(e) => setP(i, { name: e.target.value })} /></td>
        <td><input aria-label="Plan key" value={p.key} onChange={(e) => setP(i, { key: slug(e.target.value) })} /></td>
        <td><select aria-label="Program" value={p.program} onChange={(e) => setP(i, { program: e.target.value })}><option value="debt_settlement">Debt settlement</option><option value="student_loan">Student loan</option><option value="mca_debt_resolution">MCA debt resolution</option></select></td>
        <td><input aria-label="Number of payments" type="number" min={3} max={84} value={p.term_months} onChange={(e) => setP(i, { term_months: Number(e.target.value) })} /></td>
        <td><input aria-label="Fee percent" type="number" min={0} max={35} step={0.5} value={p.fee_pct} onChange={(e) => setP(i, { fee_pct: Number(e.target.value) })} /></td>
        <td><input aria-label="Description" value={p.description ?? ''} onChange={(e) => setP(i, { description: e.target.value || undefined })} /></td>
        <td><input type="checkbox" aria-label="Active" checked={p.active !== false} onChange={(e) => setP(i, { active: e.target.checked })} /></td>
        <td><button className="btn btn-ghost sm" aria-label="Remove plan" onClick={() => up({ plans: plans.filter((_, j) => j !== i) })}>×</button></td></tr>)}</tbody></table>
    <button className="btn" onClick={() => { let n = plans.length + 1; while (plans.some((p) => p.key === `plan_${n}`)) n++; up({ plans: [...plans, { key: `plan_${n}`, name: `Plan ${n}`, program: 'debt_settlement', term_months: 24, fee_pct: 25, active: true }] }); }}>+ Add plan</button>
    <Field label="Custodial accounts (comma-separated)"><input aria-label="Custodial accounts" value={accounts.join(', ')} onChange={(e) => up({ custodial_accounts: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} placeholder="e.g. NMI, Global Holdings" /></Field>
    <p className="muted small">Choosing a plan on the Enrollment screen fills in the program, number of payments and fee %. Existing enrollments keep the plan name they were created with.</p>
  </div>;
}
