import { useEffect, useState } from 'react';
import { api, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, PageHeader, Panel, statusTone, useLoad } from '../components/ui';

const KIND_LABEL: Record<string, string> = { ai_suggestion: 'AI suggestion', verified_data: 'Verified system data', executed_action: 'Executed action', pending_approval: 'Pending approval' };

export default function SunStudio() {
  const { can, tenantId, me } = useApp();
  const status = useLoad(() => api('/sunstudio/status'));
  const comps = useLoad(() => api('/sunstudio/components'));
  const agents = useLoad(() => (tenantId ? api('/sunstudio/agents') : Promise.resolve([])), [tenantId]);
  const tasks = useLoad(() => (tenantId ? api('/sunstudio/tasks') : Promise.resolve([])), [tenantId]);
  const tools = useLoad(() => api('/sunstudio/tools'));
  const [agent, setAgent] = useState(''); const [instruction, setInstruction] = useState(''); const [err, setErr] = useState<unknown>(null);
  useEffect(() => { const t = setInterval(() => tenantId && tasks.reload(), 5000); return () => clearInterval(t); }, [tenantId]);  
  const send = async () => { setErr(null); try { await api('/sunstudio/requests', { body: { agent, instruction } }); setInstruction(''); } catch (e) { setErr(e); } tasks.reload(); };
  const st = status.data?.sunstudio;
  return (
    <div>
      <PageHeader glyph="swarm" title="Sun Studio" subtitle="Aetherion's view of your existing Sun Studio. Helios, AETHER CORE, CHRONOS and the AI Swarm run in Sun Studio, not here." />
      <div className="grid-2">
        <Panel title="Gateway" actions={<Badge tone={statusTone(st?.state ?? 'unconfigured')}>{st?.state ?? '…'}</Badge>}>
          <p className="muted small">{st?.detail}</p>
          {me?.platform && <GatewaySettings onSaved={() => { status.reload(); comps.reload(); }} />}
          {!me?.platform && <p className="muted small">Only the platform owner configures the Sun Studio connection.</p>}
        </Panel>
        <Panel title="Components (as reported by Sun Studio)">
          <table className="table compact"><tbody>{comps.data?.map((c: any) => <tr key={c.key}><td><b>{c.name}</b></td><td><Badge tone={statusTone(c.status)}>{c.status}</Badge></td><td className="muted small">{typeof c.detail === 'string' ? c.detail : c.detail ? JSON.stringify(c.detail).slice(0, 80) : ''}</td></tr>)}</tbody></table>
          <p className="muted small">Aetherion never fills in these values itself. “unreachable” means the gateway could not reach Sun Studio.</p>
        </Panel>
      </div>
      {tenantId && <>
        <Panel title="Ask Sun Studio">
          {agents.data === null ? <p className="muted">Loading…</p> : agents.data.length === 0 ? <Empty>No AI Swarm agents discovered yet. {me?.platform ? 'Connect the gateway and run “Discover agents”.' : 'Ask the platform owner to connect Sun Studio.'}</Empty> : <>
            <div className="row wrap">
              <Field label="Agent"><select aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">Choose…</option>{agents.data?.filter((a: any) => a.enabled).map((a: any) => <option key={a.agent_key} value={a.agent_key}>{a.agent_name}</option>)}</select></Field>
              <Field label="Instruction"><input style={{ minWidth: 380 }} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="e.g. Summarize this week's pipeline" /></Field>
              <button className="btn btn-gold" disabled={!agent || !instruction || !can('ai.use')} onClick={send}>Send to Helios</button>
            </div>
            <ErrorNote error={err} />
          </>}
        </Panel>
        <Panel title="Tasks">
          {tasks.data?.length === 0 ? <Empty>No tasks yet.</Empty> : tasks.data?.map((t: any) => <div key={t.id} className="ai-task">
            <div className="row wrap"><Badge tone={statusTone(t.status)}>{t.status}</Badge>{t.result_kind && <Badge tone={statusTone(t.result_kind)}>{KIND_LABEL[t.result_kind]}</Badge>}<b>{t.agent_key}</b><span className="muted">{t.instruction}</span><time>{when(t.created_at)}</time></div>
            {t.tool_calls?.length > 0 && <div className="tool-calls">{t.tool_calls.map((c: any, i: number) => <span key={i} className="chip">{c.tool} → <Badge tone={statusTone(c.outcome === 'succeeded' ? 'verified_data' : c.outcome)}>{c.outcome}</Badge>{c.reason ? ` (${c.reason})` : ''}</span>)}</div>}
            {t.result && <pre className="result">{typeof t.result === 'string' ? t.result : JSON.stringify(t.result, null, 2).slice(0, 1200)}</pre>}
            {t.error && <small className="err">{t.error}</small>}
          </div>)}
        </Panel>
        <Panel title="Agent access grants (which Aetherion tools each Sun Studio agent may use here)">
          <table className="table compact"><thead><tr><th>Agent</th><th>Tools</th><th>Source</th><th>Last seen</th><th /></tr></thead>
            <tbody>{agents.data?.map((a: any) => <GrantRow key={a.id} a={a} tools={tools.data ?? []} editable={can('ai.admin')} onSaved={agents.reload} />)}</tbody></table>
          <p className="muted small">Agents can never exceed the permissions of the person who asked. Refunds and other consequential actions always wait for human approval.</p>
        </Panel>
      </>}
    </div>
  );
}

function GatewaySettings({ onSaved }: { onSaved: () => void }) {
  const s = useLoad(() => api('/sunstudio/settings'));
  const [f, setF] = useState<any>(null); const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (s.data) setF({ url: s.data.url, callback_url: s.data.callback_url, service_token: '', paths: s.data.paths }); }, [s.data]);
  if (!f) return null;
  const save = async () => { setErr(null); try { await api('/sunstudio/settings', { method: 'PUT', body: { url: f.url, callback_url: f.callback_url, paths: f.paths, ...(f.service_token ? { service_token: f.service_token } : {}) } }); setMsg('Saved.'); onSaved(); } catch (e) { setErr(e); } };
  const sync = async () => { setErr(null); try { const r = await api('/sunstudio/agents/sync', { body: {} }); setMsg(`Discovered ${r.length} agent(s).`); onSaved(); } catch (e) { setErr(e); } };
  return <div className="stack">
    <div className="row wrap">
      <Field label="Sun Studio URL"><input value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="http://127.0.0.1:5050" /></Field>
      <Field label="Service token" hint={s.data?.service_token ? 'set — leave blank to keep' : 'not set'}><input type="password" value={f.service_token} onChange={(e) => setF({ ...f, service_token: e.target.value })} /></Field>
      <Field label="Callback URL (how Sun Studio reaches Aetherion)"><input value={f.callback_url} onChange={(e) => setF({ ...f, callback_url: e.target.value })} /></Field>
    </div>
    <details><summary>Endpoint mapping (adjust to the real Sun Studio interfaces)</summary>
      <div className="form-grid">{Object.entries(f.paths).map(([k, v]) => <Field key={k} label={k}><input value={v as string} onChange={(e) => setF({ ...f, paths: { ...f.paths, [k]: e.target.value } })} /></Field>)}</div></details>
    <div className="row"><button className="btn btn-gold" onClick={save}>Save</button><button className="btn" onClick={sync} disabled={!s.data?.url || !s.data?.service_token} title={!s.data?.url || !s.data?.service_token ? 'Save the Sun Studio URL and service token first' : undefined}>Discover agents</button></div>
    {(!s.data?.url || !s.data?.service_token) && <p className="muted small">Discovery is available once the gateway URL and service token for the local Sun Studio (D:\\AI) are saved.</p>}
    <ErrorNote error={err} />{msg && <p className="muted small">{msg}</p>}
  </div>;
}

function GrantRow({ a, tools, editable, onSaved }: { a: any; tools: any[]; editable: boolean; onSaved: () => void }) {
  const [edit, setEdit] = useState(false); const [sel, setSel] = useState<string[]>(a.tools); const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await api(`/sunstudio/agents/${a.agent_key}/grant`, { method: 'PUT', body: { tools: sel, enabled: true } }); setEdit(false); onSaved(); } catch (e) { setErr(e); } };
  return <tr><td><b>{a.agent_name}</b><br /><small className="muted">{a.agent_key}</small></td>
    <td>{edit ? <div className="tool-pick">{tools.map((t) => <label key={t.tool} className="check"><input type="checkbox" checked={sel.includes(t.tool)} onChange={(e) => setSel(e.target.checked ? [...sel, t.tool] : sel.filter((x) => x !== t.tool))} />{t.tool} <small className="muted">({t.mode}, needs {t.permission})</small></label>)}<ErrorNote error={err} /></div>
      : a.tool_details.map((t: any) => <span key={t.tool} className="chip">{t.tool}{t.mode === 'approval' && <Badge tone="warn">approval</Badge>}</span>)}</td>
    <td>{a.tenant_id ? 'tenant override' : a.source}</td><td>{when(a.last_seen_at)}</td>
    <td>{editable && (edit ? <><button className="btn sm btn-gold" onClick={save}>Save</button><button className="btn sm btn-ghost" onClick={() => setEdit(false)}>Cancel</button></> : <button className="btn sm" onClick={() => setEdit(true)}>Edit</button>)}</td></tr>;
}
