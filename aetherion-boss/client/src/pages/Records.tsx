import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, PageHeader, Panel, statusTone, useLoad } from '../components/ui';
import { FormRenderer } from '../components/FormRenderer';

/** Fully dynamic module page: table + form generated from the published entity/form configuration. */
export default function Records() {
  const { entity = '' } = useParams();
  const { can } = useApp();
  const [q, setQ] = useState('');
  const recs = useLoad(() => api(`/records/${entity}${q ? `?q=${encodeURIComponent(q)}` : ''}`), [entity, q]);
  const forms = useLoad(() => api('/designer/configs?kind=form'), [entity]);
  const form = (forms.data ?? []).find((f: any) => f.status === 'published' && f.document.entity === entity)?.document ?? null;
  const [adding, setAdding] = useState(false); const [err, setErr] = useState<unknown>(null);
  const ent = recs.data?.entity?.doc;
  const cols = ent?.fields.filter((f: any) => f.type !== 'long_text').slice(0, 7) ?? [];
  const setStatus = async (id: string, status: string) => { try { await api(`/records/${entity}/${id}`, { method: 'PATCH', body: { status } }); recs.reload(); } catch (e) { setErr(e); } };
  return (
    <div>
      <PageHeader glyph="designer" title={ent?.plural ?? entity} subtitle={`Custom module built in the System Designer · schema v${recs.data?.entity?.version ?? '–'}${form ? ` · form “${form.title}”` : ''}`}
        actions={can('records.write') && ent && <button className="btn btn-gold" onClick={() => setAdding(!adding)}>{adding ? 'Close form' : `New ${ent.label}`}</button>} />
      <ErrorNote error={recs.error ?? err} />
      {adding && ent && <Panel title={form?.title ?? `New ${ent.label}`}><FormRenderer entityKey={entity} entity={ent} form={form} onSaved={() => recs.reload()} /></Panel>}
      <div className="toolbar"><input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <Panel>
        {recs.data?.records.length === 0 ? <Empty>No records yet.</Empty> : <table className="table"><thead><tr>{cols.map((c: any) => <th key={c.key}>{c.label}</th>)}<th>Status</th><th>Created</th></tr></thead>
          <tbody>{recs.data?.records.map((r: any) => <tr key={r.id}>{cols.map((c: any) => <td key={c.key}>{Array.isArray(r.data[c.key]) ? r.data[c.key].join(', ') : String(r.data[c.key] ?? '')}</td>)}
            <td>{ent.statuses?.length && can('records.write') ? <select aria-label="Status" value={r.status ?? ''} onChange={(e) => setStatus(r.id, e.target.value)}>{ent.statuses.map((s: string) => <option key={s}>{s}</option>)}</select> : <Badge tone={statusTone(r.status)}>{r.status}</Badge>}</td>
            <td>{when(r.created_at)}</td></tr>)}</tbody></table>}
      </Panel>
    </div>
  );
}
